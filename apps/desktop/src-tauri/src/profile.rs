//! The user's page, opened from the avatar: what GitHub knows about the account (bio, status, contributions, pinned
//! and active repositories, languages, organisations, social accounts) and a layout of blocks the user arranges, in
//! the spirit of Bento and Linktree. The layout lives in `ava.json`; GitHub's part is read each time, through `gh`.
//! Home is a dashboard of the same blocks, in a layout of its own that the lead (the user's agent) may one day write.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::cover::Banner;
use crate::github;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// Blocks the page knows how to draw. An unknown kind is refused, so a typo never lands in the file.
const KINDS: [&str; 50] = [
    "stats",
    "contributions",
    "pinned",
    "languages",
    "activeRepos",
    "orgs",
    "repo",
    "link",
    "links",
    "socials",
    "note",
    "heading",
    "image",
    "location",
    "qr",
    "projects",
    "time",
    // Widgets: a carousel of repositories or images, level and streak, the task in hand, progress rings, a quote.
    "carousel",
    "level",
    "now",
    "ring",
    "quote",
    // Social widgets: a place on a map, a Spotify track, a YouTube video, a post on X or Bluesky, a booking link.
    "map",
    "music",
    "video",
    "post",
    "booking",
    // Widgets stacked on one tile, as iOS's Smart Stacks: `items` holds them.
    "stack",
    // AVA's own game, on the page and on Home: the streak, the year, the badges, the hours, the tasks shipped, the
    // languages edited.
    "streak",
    "heatmap",
    "badges",
    "hours",
    "shipped",
    "codeLanguages",
    // Home only: what is happening now across the projects.
    "greeting",
    "today",
    "activity",
    "agents",
    "needs",
    "inflight",
    "usage",
    "companion",
    // A project's pages only (pages.rs): its tasks, filtered, as a list, a chart or a count, and its services.
    "taskList",
    "taskChart",
    "taskCount",
    "services",
    // A project's monitoring blocks: its metrics source's series as a chart, a stat, a gauge or a table.
    "metricSeries",
    "metricStat",
    "metricGauge",
    "metricTable",
];
/// Kinds that only Home draws: they read the running agents, what needs you and the agents' usage.
const HOME_ONLY: [&str; 8] = [
    "greeting",
    "today",
    "activity",
    "agents",
    "needs",
    "inflight",
    "usage",
    "companion",
];
/// Kinds that only a project's pages draw: they read the project's tasks and services.
const PROJECT_ONLY: [&str; 8] = [
    "taskList",
    "taskChart",
    "taskCount",
    "services",
    "metricSeries",
    "metricStat",
    "metricGauge",
    "metricTable",
];
/// The other kinds a project's page takes: the content ones, and Home's that read the time and tasks of the projects
/// they are given (a page gives its own project).
const ON_PAGES: [&str; 14] = [
    "note",
    "heading",
    "link",
    "links",
    "image",
    "quote",
    "repo",
    "stack",
    "activity",
    "shipped",
    "heatmap",
    "hours",
    "codeLanguages",
    "time",
];
/// What a task block's filter may say, as the board's filter (`TaskFilter` in the UI), and `doneWithin`: done in the
/// last so many days.
const FILTER_LISTS: [&str; 9] = [
    "statuses",
    "types",
    "priorities",
    "services",
    "versions",
    "links",
    "dues",
    "tags",
    "members",
];
/// What a chart groups the tasks by.
pub const FIELDS: [&str; 9] = [
    "status", "type", "priority", "service", "tag", "member", "size", "version", "doneWeek",
];
/// Kinds that do not go in a stack: a section title spans the page, and stacks do not nest.
const UNSTACKABLE: [&str; 2] = ["heading", "stack"];
const MAX_STACK: usize = 8;
const MAX_BLOCKS: usize = 80;
const MAX_LINKS: usize = 40;
const MAX_COLUMNS: u8 = 4;
const MAX_ROWS: u8 = 3;
/// Home is wider: a dashboard over the whole canvas.
const MAX_HOME_COLUMNS: u8 = 6;

/// The page's layout and the user's own words. Every field is optional: an empty profile shows GitHub's data in the
/// default layout.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    /// Shown in place of the GitHub name.
    #[serde(default)]
    pub name: Option<String>,
    /// A short line under the name: a role, pronouns.
    #[serde(default)]
    pub headline: Option<String>,
    /// Markdown, in place of the GitHub bio.
    #[serde(default)]
    pub bio: Option<String>,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub cover: Option<Banner>,
    /// One of the UI's colour ids (`auto`, `blue`…); `None` keeps AVA's accent.
    #[serde(default)]
    pub accent: Option<String>,
    #[serde(default)]
    pub layout: Layout,
    #[serde(default = "default_columns")]
    pub columns: u8,
    #[serde(default)]
    pub cards: CardStyle,
    /// `None` until the user changes the layout: the UI then shows its default one.
    #[serde(default)]
    pub blocks: Option<Vec<Block>>,
}

impl Default for Profile {
    fn default() -> Self {
        Self {
            name: None,
            headline: None,
            bio: None,
            location: None,
            cover: None,
            accent: None,
            layout: Layout::default(),
            columns: default_columns(),
            cards: CardStyle::default(),
            blocks: None,
        }
    }
}

fn default_columns() -> u8 {
    MAX_COLUMNS
}

/// Where the header sits: a column on the left, as Bento, or centred above the blocks, as Linktree.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Layout {
    #[default]
    Split,
    Centered,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CardStyle {
    #[default]
    Outline,
    Filled,
    Plain,
}

/// One tile of the grid. Which fields matter depends on `kind`: a link's `url`, a note's `text`, a list's `links`.
#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    pub id: String,
    pub kind: String,
    /// Columns and rows it spans.
    pub w: u8,
    pub h: u8,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    /// A `data:` URL: the linked site's icon, fetched once.
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub links: Vec<Link>,
    /// A picture of the linked page (its `og:image`), a track's cover or a video's thumbnail.
    #[serde(default)]
    pub image: Option<String>,
    /// A stack's widgets, the first one shown first.
    #[serde(default)]
    pub items: Vec<Block>,
    /// A task block's filter (a page's): the board's filter, as the UI writes it (`statuses`, `tags`, `members`…).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter: Option<serde_json::Map<String, serde_json::Value>>,
    /// What a chart groups the tasks by (`FIELDS`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    /// A chart's shape: `bar` or `donut`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chart: Option<String>,
    /// What a chart or a count adds up: `tasks` (the default) or `points`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub measure: Option<String>,
    /// A monitoring block's PromQL queries (metrics.rs), each with its legend.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub queries: Vec<crate::metrics::MetricQuery>,
    /// The values' unit, as Grafana names them (`percent`, `s`, `bytes`, `reqps`…).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    /// The colour a value takes from each step up.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub thresholds: Vec<crate::metrics::Threshold>,
    /// The window it shows, back from now: `6h`, `7d`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range: Option<String>,
    /// How often it reads its queries again: `30s`, `5m`; never when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh: Option<String>,
    /// A gauge's ends, and the axis' when set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decimals: Option<u8>,
    /// How a stat or a gauge sums a series up (`metrics::REDUCERS`); the last value when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reduce: Option<String>,
    /// The source a monitoring block reads: a data source of the page's map, or a project's source (its first when
    /// unset).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub datasource: Option<String>,
    /// How some of its series or columns show: renamed, in another unit or colour, hidden (Grafana's overrides).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<crate::metrics::FieldOverride>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub id: String,
    pub label: String,
    pub url: String,
    #[serde(default)]
    pub icon: Option<String>,
}

#[tauri::command]
pub fn profile(store: State<'_, Store>) -> Profile {
    store.read(|d| d.settings.profile.clone())
}

#[tauri::command]
pub fn save_profile(store: State<'_, Store>, profile: Profile) -> Result<Profile> {
    let profile = clean(profile)?;
    store.write(|d| {
        d.settings.profile = profile.clone();
        Ok(profile)
    })
}

/// Home's dashboard: the same blocks as the page, on a wider grid. `origin` says who arranged it, so the lead can one
/// day lay out the morning's Home and the user still knows it was not them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeLayout {
    #[serde(default)]
    pub origin: Origin,
    #[serde(default = "home_columns")]
    pub columns: u8,
    /// `None` until the user (or the lead) arranges it: the UI then shows its default dashboard.
    #[serde(default)]
    pub blocks: Option<Vec<Block>>,
}

impl Default for HomeLayout {
    fn default() -> Self {
        Self {
            origin: Origin::default(),
            columns: home_columns(),
            blocks: None,
        }
    }
}

fn home_columns() -> u8 {
    MAX_HOME_COLUMNS
}

/// Who arranged a layout.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Origin {
    #[default]
    User,
    /// The user's agent (Hermes, before it was removed).
    #[serde(alias = "hermes")]
    Agent,
}

#[tauri::command]
pub fn home_layout(store: State<'_, Store>) -> HomeLayout {
    store.read(|d| d.settings.home.clone())
}

#[tauri::command]
pub fn save_home_layout(store: State<'_, Store>, layout: HomeLayout) -> Result<HomeLayout> {
    let layout = clean_home(layout)?;
    store.write(|d| {
        d.settings.home = layout.clone();
        Ok(layout)
    })
}

/// The grids that draw blocks.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Surface {
    Profile,
    Home,
    Project,
}

/// Which blocks a grid takes and how wide they go.
#[derive(Clone, Copy)]
struct Grid {
    surface: Surface,
    columns: u8,
}

impl Grid {
    fn takes(self, kind: &str) -> bool {
        match self.surface {
            Surface::Profile => KINDS.contains(&kind) && !HOME_ONLY.contains(&kind) && !PROJECT_ONLY.contains(&kind),
            Surface::Home => KINDS.contains(&kind) && !PROJECT_ONLY.contains(&kind),
            Surface::Project => PROJECT_ONLY.contains(&kind) || ON_PAGES.contains(&kind),
        }
    }
}

/// A project page's blocks (pages.rs), on a grid of `columns`.
pub(crate) fn clean_page_blocks(blocks: &mut [Block], columns: u8) -> Result<()> {
    clean_blocks(
        blocks,
        Grid {
            surface: Surface::Project,
            columns,
        },
    )
}

fn clean_home(mut layout: HomeLayout) -> Result<HomeLayout> {
    layout.columns = layout.columns.clamp(2, MAX_HOME_COLUMNS);
    if let Some(blocks) = &mut layout.blocks {
        clean_blocks(
            blocks,
            Grid {
                surface: Surface::Home,
                columns: MAX_HOME_COLUMNS,
            },
        )?;
    }
    Ok(layout)
}

fn clean_blocks(blocks: &mut [Block], grid: Grid) -> Result<()> {
    if blocks.len() > MAX_BLOCKS {
        return Err(format!("A page holds {MAX_BLOCKS} blocks at most."));
    }
    let mut ids = HashSet::new();
    for block in blocks.iter_mut() {
        clean_block(block, &mut ids, false, grid)?;
    }
    Ok(())
}

/// Trims the text, drops empty fields, keeps sizes in the grid and refuses addresses that are not web or mail links.
fn clean(mut profile: Profile) -> Result<Profile> {
    for field in [
        &mut profile.name,
        &mut profile.headline,
        &mut profile.bio,
        &mut profile.location,
        &mut profile.accent,
    ] {
        *field = trimmed(field.take());
    }
    profile.columns = profile.columns.clamp(2, MAX_COLUMNS);
    if let Some(Banner::Image { url, .. }) = &profile.cover
        && !is_web(url)
    {
        return Err("An image address starts with https://.".to_owned());
    }
    if let Some(blocks) = &mut profile.blocks {
        clean_blocks(
            blocks,
            Grid {
                surface: Surface::Profile,
                columns: MAX_COLUMNS,
            },
        )?;
    }
    Ok(profile)
}

/// One block, and a stack's widgets in turn; `ids` are unique over the whole page, stacked widgets included.
fn clean_block(block: &mut Block, ids: &mut HashSet<String>, stacked: bool, grid: Grid) -> Result<()> {
    if !grid.takes(&block.kind) {
        return Err(format!("Unknown block “{}”.", block.kind));
    }
    if stacked && UNSTACKABLE.contains(&block.kind.as_str()) {
        return Err(format!("A “{}” block does not go in a stack.", block.kind));
    }
    if block.id.trim().is_empty() || !ids.insert(block.id.clone()) {
        return Err("Each block needs an id of its own.".to_owned());
    }
    block.w = block.w.clamp(1, grid.columns);
    block.h = block.h.clamp(1, MAX_ROWS);
    block.title = trimmed(block.title.take());
    block.url = trimmed(block.url.take());
    block.image = trimmed(block.image.take());
    if let Some(url) = &block.url
        && !(is_web(url) || url.starts_with("mailto:") || is_repo_path(url))
    {
        return Err(format!(
            "“{url}” is not a web address (https://…) or an email link (mailto:…)."
        ));
    }
    if let Some(image) = &block.image
        && !is_web(image)
    {
        return Err("An image address starts with https://.".to_owned());
    }
    if block.links.len() > MAX_LINKS {
        return Err(format!("A list holds {MAX_LINKS} links at most."));
    }
    for link in &mut block.links {
        link.label = link.label.trim().to_owned();
        link.url = link.url.trim().to_owned();
        if !(is_web(&link.url) || link.url.starts_with("mailto:")) {
            return Err(format!("“{}” is not a web address or an email link.", link.url));
        }
    }
    if block.kind != "stack" {
        block.items.clear();
    } else if block.items.len() > MAX_STACK {
        return Err(format!("A stack holds {MAX_STACK} widgets at most."));
    }
    for item in &mut block.items {
        clean_block(item, ids, true, grid)?;
    }
    clean_task_fields(block)?;
    clean_metric_fields(block)
}

/// A monitoring block's queries, unit, thresholds, range and refresh, checked; other blocks lose them.
fn clean_metric_fields(block: &mut Block) -> Result<()> {
    if !crate::metrics::is_metric(&block.kind) {
        block.queries.clear();
        block.unit = None;
        block.thresholds.clear();
        block.range = None;
        block.refresh = None;
        block.min = None;
        block.max = None;
        block.decimals = None;
        block.reduce = None;
        block.datasource = None;
        block.fields.clear();
        return Ok(());
    }
    block.datasource = trimmed(block.datasource.take());
    crate::metrics::clean_fields(&mut block.fields)?;
    crate::metrics::clean_queries(&mut block.queries)?;
    crate::metrics::clean_thresholds(&mut block.thresholds)?;
    block.unit = trimmed(block.unit.take()).filter(|u| u != "none" && u != "short");
    if block.unit.as_ref().is_some_and(|u| u.chars().count() > 40) {
        return Err("A unit is 40 characters at most.".to_owned());
    }
    block.range = match trimmed(block.range.take()) {
        Some(range) => Some(crate::metrics::clean_range(&range)?),
        None => None,
    };
    block.refresh = match trimmed(block.refresh.take()) {
        Some(refresh) => crate::metrics::clean_refresh(&refresh)?,
        None => None,
    };
    block.min = block.min.filter(|v| v.is_finite());
    block.max = block.max.filter(|v| v.is_finite());
    block.decimals = block.decimals.map(|d| d.min(10));
    block.reduce = trimmed(block.reduce.take()).filter(|r| r != "last");
    if let Some(reduce) = &block.reduce
        && !crate::metrics::REDUCERS.contains(&reduce.as_str())
    {
        return Err(format!(
            "A stat sums its series up as one of {}, not “{reduce}”.",
            crate::metrics::REDUCERS.join(", ")
        ));
    }
    if block.kind != "metricStat" && block.kind != "metricGauge" {
        block.reduce = None;
    }
    Ok(())
}

/// A task block's filter, field, chart and measure, checked; other blocks lose them.
fn clean_task_fields(block: &mut Block) -> Result<()> {
    let kind = block.kind.as_str();
    if !matches!(kind, "taskList" | "taskChart" | "taskCount") {
        block.filter = None;
        block.field = None;
        block.chart = None;
        block.measure = None;
        return Ok(());
    }
    if let Some(filter) = &mut block.filter {
        for (key, value) in filter.iter_mut() {
            let fine = match key.as_str() {
                "text" => value.is_string(),
                "archived" => value.is_boolean(),
                "doneWithin" => value.as_u64().is_some_and(|d| (1..=366).contains(&d)),
                k if FILTER_LISTS.contains(&k) => value
                    .as_array()
                    .is_some_and(|list| list.iter().all(serde_json::Value::is_string)),
                _ => {
                    return Err(format!(
                        "A task filter has no “{key}”: it takes {}, text, archived and doneWithin.",
                        FILTER_LISTS.join(", ")
                    ));
                }
            };
            if !fine {
                return Err(format!(
                    "The filter's “{key}” is a list of names (doneWithin a number of days, archived true or false)."
                ));
            }
        }
        filter.retain(|_, v| !(v.is_null() || v.as_array().is_some_and(Vec::is_empty)));
        if filter.is_empty() {
            block.filter = None;
        }
    }
    if kind != "taskChart" {
        block.field = None;
        block.chart = None;
    }
    if let Some(field) = &block.field
        && !FIELDS.contains(&field.as_str())
    {
        return Err(format!(
            "A chart groups by one of {}, not “{field}”.",
            FIELDS.join(", ")
        ));
    }
    if let Some(chart) = &block.chart
        && !matches!(chart.as_str(), "bar" | "donut")
    {
        return Err(format!("A chart is a bar or a donut, not “{chart}”."));
    }
    if kind == "taskList" {
        block.measure = None;
    }
    if let Some(measure) = &block.measure
        && !matches!(measure.as_str(), "tasks" | "points")
    {
        return Err(format!("A chart or a count adds up tasks or points, not “{measure}”."));
    }
    Ok(())
}

fn trimmed(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

fn is_web(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://")
}

/// `owner/name`, as a repository block names its repository.
fn is_repo_path(value: &str) -> bool {
    let mut parts = value.split('/');
    let ok = |p: Option<&str>| {
        p.is_some_and(|p| {
            !p.is_empty()
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        })
    };
    ok(parts.next()) && ok(parts.next()) && parts.next().is_none()
}

// GitHub's side.

/// What GitHub knows about the linked account, as the page shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubProfile {
    /// `github`, or `gitlab` for a GitLab account's page (`gitlab_profile.rs`): the page names the site.
    pub provider: String,
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: String,
    pub url: String,
    pub bio: Option<String>,
    pub company: Option<String>,
    pub location: Option<String>,
    pub website: Option<String>,
    pub twitter: Option<String>,
    pub hireable: bool,
    /// ISO 8601.
    pub created_at: String,
    pub status: Option<Status>,
    pub followers: u64,
    pub following: u64,
    pub repositories: u64,
    pub gists: u64,
    /// Over the account's own repositories (forks left out).
    pub stars: u64,
    pub socials: Vec<Social>,
    pub orgs: Vec<Org>,
    pub pinned: Vec<RepoCard>,
    /// Most starred first.
    pub top_repos: Vec<RepoCard>,
    /// Where the commits of the last year went, most first.
    pub active: Vec<ActiveRepo>,
    /// Over the account's own repositories, largest first.
    pub languages: Vec<LanguageShare>,
    pub contributions: Contributions,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// The emoji itself, not GitHub's `:shortcode:`.
    pub emoji: Option<String>,
    /// GitHub's own emoji (`:shipit:`) are images.
    pub emoji_url: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Social {
    /// GitHub's provider name, lower case: `twitter`, `linkedin`, `mastodon`, `generic`…
    pub provider: String,
    pub label: Option<String>,
    pub url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Org {
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoCard {
    pub name: String,
    pub full_name: String,
    pub description: Option<String>,
    pub url: String,
    pub stars: u64,
    pub forks: u64,
    pub language: Option<String>,
    pub language_color: Option<String>,
    pub private: bool,
    pub pushed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRepo {
    pub repo: RepoCard,
    pub commits: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanguageShare {
    pub name: String,
    pub color: Option<String>,
    pub bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Contributions {
    pub total: u64,
    pub commits: u64,
    pub pull_requests: u64,
    pub issues: u64,
    pub reviews: u64,
    /// Contributions to private repositories, counted but not detailed.
    pub private: u64,
    /// Every day of the last year, oldest first, weeks starting on Sunday.
    pub days: Vec<Day>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Day {
    /// `YYYY-MM-DD`.
    pub date: String,
    pub count: u64,
}

const QUERY: &str = r"
query {
  viewer {
    login name bio company location websiteUrl twitterUsername isHireable createdAt url
    avatarUrl(size: 400)
    status { emojiHTML message }
    followers { totalCount }
    following { totalCount }
    gists(privacy: PUBLIC) { totalCount }
    socialAccounts(first: 12) { nodes { provider displayName url } }
    organizations(first: 24) { nodes { login name avatarUrl url } }
    pinnedItems(first: 6, types: REPOSITORY) { nodes { ... on Repository { ...card } } }
    repositories(first: 100, ownerAffiliations: OWNER, isFork: false, orderBy: {field: STARGAZERS, direction: DESC}) {
      totalCount
      nodes {
        ...card
        languages(first: 10, orderBy: {field: SIZE, direction: DESC}) { edges { size node { name color } } }
      }
    }
    contributionsCollection {
      totalCommitContributions totalPullRequestContributions totalIssueContributions
      totalPullRequestReviewContributions restrictedContributionsCount
      contributionCalendar { totalContributions weeks { contributionDays { date contributionCount } } }
      commitContributionsByRepository(maxRepositories: 8) { contributions { totalCount } repository { ...card } }
    }
  }
}
fragment card on Repository {
  name nameWithOwner description url stargazerCount forkCount isPrivate pushedAt primaryLanguage { name color }
}";

#[derive(Deserialize)]
struct Answer {
    viewer: Viewer,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Viewer {
    login: String,
    name: Option<String>,
    bio: Option<String>,
    company: Option<String>,
    location: Option<String>,
    website_url: Option<String>,
    twitter_username: Option<String>,
    is_hireable: bool,
    created_at: String,
    url: String,
    avatar_url: String,
    status: Option<ApiStatus>,
    followers: Count,
    following: Count,
    gists: Count,
    social_accounts: Nodes<ApiSocial>,
    organizations: Option<Nodes<ApiOrg>>,
    pinned_items: Nodes<Option<ApiRepo>>,
    repositories: Repositories,
    contributions_collection: ApiContributions,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Count {
    total_count: u64,
}

#[derive(Deserialize)]
struct Nodes<T> {
    nodes: Vec<T>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiStatus {
    #[serde(rename = "emojiHTML")]
    emoji_html: Option<String>,
    message: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiSocial {
    provider: String,
    display_name: Option<String>,
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiOrg {
    login: String,
    name: Option<String>,
    avatar_url: String,
    url: String,
}

/// A pinned gist has none of these fields, so every one is optional.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiRepo {
    name: Option<String>,
    name_with_owner: Option<String>,
    description: Option<String>,
    url: Option<String>,
    #[serde(default)]
    stargazer_count: u64,
    #[serde(default)]
    fork_count: u64,
    #[serde(default)]
    is_private: bool,
    pushed_at: Option<String>,
    primary_language: Option<ApiLanguage>,
    languages: Option<ApiLanguages>,
}

#[derive(Deserialize)]
struct ApiLanguage {
    name: String,
    color: Option<String>,
}

#[derive(Deserialize)]
struct ApiLanguages {
    edges: Vec<ApiLanguageEdge>,
}

#[derive(Deserialize)]
struct ApiLanguageEdge {
    size: u64,
    node: ApiLanguage,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Repositories {
    total_count: u64,
    nodes: Vec<ApiRepo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiContributions {
    total_commit_contributions: u64,
    total_pull_request_contributions: u64,
    total_issue_contributions: u64,
    total_pull_request_review_contributions: u64,
    restricted_contributions_count: u64,
    contribution_calendar: Calendar,
    commit_contributions_by_repository: Vec<ByRepo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Calendar {
    total_contributions: u64,
    weeks: Vec<Week>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Week {
    contribution_days: Vec<ApiDay>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiDay {
    date: String,
    contribution_count: u64,
}

#[derive(Deserialize)]
struct ByRepo {
    contributions: Count,
    repository: ApiRepo,
}

#[tauri::command]
pub async fn github_profile(store: State<'_, Store>) -> Result<GitHubProfile> {
    if store.read(|d| d.settings.github.is_none()) {
        return Err("Connect your GitHub account in Settings first.".into());
    }
    let token = github::blocking(github::gh_token).await?;
    let answer: Answer = github::graphql(&github::client()?, &token, QUERY).await?;
    Ok(build(answer.viewer))
}

fn build(v: Viewer) -> GitHubProfile {
    let c = v.contributions_collection;
    let stars = v.repositories.nodes.iter().map(|r| r.stargazer_count).sum();
    let languages = languages(&v.repositories.nodes);
    let top_repos = v
        .repositories
        .nodes
        .into_iter()
        .filter(|r| !r.is_private)
        .filter_map(card)
        .take(6)
        .collect();
    GitHubProfile {
        provider: "github".into(),
        login: v.login,
        name: trimmed(v.name),
        avatar_url: v.avatar_url,
        url: v.url,
        bio: trimmed(v.bio),
        company: trimmed(v.company),
        location: trimmed(v.location),
        website: trimmed(v.website_url),
        twitter: trimmed(v.twitter_username),
        hireable: v.is_hireable,
        created_at: v.created_at,
        status: v.status.map(|s| Status {
            emoji: s.emoji_html.as_deref().map(strip_tags).filter(|e| !e.is_empty()),
            emoji_url: s.emoji_html.as_deref().and_then(image_src),
            message: trimmed(s.message),
        }),
        followers: v.followers.total_count,
        following: v.following.total_count,
        repositories: v.repositories.total_count,
        gists: v.gists.total_count,
        stars,
        socials: v
            .social_accounts
            .nodes
            .into_iter()
            .map(|s| Social {
                provider: s.provider.to_lowercase(),
                label: trimmed(s.display_name),
                url: s.url,
            })
            .collect(),
        orgs: v
            .organizations
            .map(|o| o.nodes)
            .unwrap_or_default()
            .into_iter()
            .map(|o| Org {
                login: o.login,
                name: trimmed(o.name),
                avatar_url: o.avatar_url,
                url: o.url,
            })
            .collect(),
        pinned: v.pinned_items.nodes.into_iter().flatten().filter_map(card).collect(),
        top_repos,
        active: c
            .commit_contributions_by_repository
            .into_iter()
            .filter_map(|r| {
                Some(ActiveRepo {
                    commits: r.contributions.total_count,
                    repo: card(r.repository)?,
                })
            })
            .collect(),
        languages,
        contributions: Contributions {
            total: c.contribution_calendar.total_contributions,
            commits: c.total_commit_contributions,
            pull_requests: c.total_pull_request_contributions,
            issues: c.total_issue_contributions,
            reviews: c.total_pull_request_review_contributions,
            private: c.restricted_contributions_count,
            days: c
                .contribution_calendar
                .weeks
                .into_iter()
                .flat_map(|w| w.contribution_days)
                .map(|d| Day {
                    date: d.date,
                    count: d.contribution_count,
                })
                .collect(),
        },
    }
}

fn card(r: ApiRepo) -> Option<RepoCard> {
    Some(RepoCard {
        name: r.name?,
        full_name: r.name_with_owner?,
        description: trimmed(r.description),
        url: r.url?,
        stars: r.stargazer_count,
        forks: r.fork_count,
        language_color: r.primary_language.as_ref().and_then(|l| l.color.clone()),
        language: r.primary_language.map(|l| l.name),
        private: r.is_private,
        pushed_at: r.pushed_at,
    })
}

/// Bytes per language over the repositories, largest first, eight at most.
fn languages(repos: &[ApiRepo]) -> Vec<LanguageShare> {
    let mut totals: HashMap<String, (u64, Option<String>)> = HashMap::new();
    for edge in repos.iter().filter_map(|r| r.languages.as_ref()).flat_map(|l| &l.edges) {
        let entry = totals
            .entry(edge.node.name.clone())
            .or_insert((0, edge.node.color.clone()));
        entry.0 += edge.size;
    }
    let mut shares: Vec<LanguageShare> = totals
        .into_iter()
        .map(|(name, (bytes, color))| LanguageShare { name, color, bytes })
        .collect();
    shares.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.name.cmp(&b.name)));
    shares.truncate(8);
    shares
}

/// `<img … src="https://…">` gives its address.
fn image_src(html: &str) -> Option<String> {
    let start = html.find("<img")?;
    let rest = &html[start..];
    let src = rest.split("src=\"").nth(1)?.split('"').next()?;
    src.starts_with("https://").then(|| src.to_owned())
}

/// `<div><g-emoji …>🚀</g-emoji></div>` gives `🚀`.
fn strip_tags(html: &str) -> String {
    let mut text = String::new();
    let mut in_tag = false;
    for c in html.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag => text.push(c),
            _ => {}
        }
    }
    text.trim().to_owned()
}

/// What a link shows on a card: read from the site's oEmbed answer (Spotify, YouTube, X, Bluesky), else from the
/// page's Open Graph tags. Nothing needs an account or a key.
#[derive(Debug, Default, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkPreview {
    pub title: Option<String>,
    /// The page's description, a track's artist and album, or a post's text.
    pub description: Option<String>,
    /// An `https://` picture: the page's `og:image`, a cover or a thumbnail.
    pub image: Option<String>,
    pub author: Option<String>,
    pub site: Option<String>,
}

/// Pages are read this far: their `<head>` is all a preview needs.
const MAX_PAGE_BYTES: usize = 768 * 1024;

#[derive(Deserialize, Default)]
struct OEmbed {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    author_name: Option<String>,
    #[serde(default)]
    thumbnail_url: Option<String>,
    #[serde(default)]
    provider_name: Option<String>,
    #[serde(default)]
    html: Option<String>,
}

#[tauri::command]
pub async fn link_preview(url: String) -> Result<LinkPreview> {
    let parsed = reqwest::Url::parse(url.trim()).map_err(|_| format!("“{url}” is not a web address."))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!("“{url}” is not a web address."));
    }
    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Macintosh) AVA Code")
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let host = parsed
        .host_str()
        .unwrap_or_default()
        .trim_start_matches("www.")
        .to_owned();
    let mut preview = LinkPreview::default();
    if let Some(endpoint) = oembed_endpoint(&host) {
        let mut api = reqwest::Url::parse(endpoint).map_err(|e| e.to_string())?;
        api.query_pairs_mut().append_pair("url", parsed.as_str());
        if let Ok(response) = client.get(api).send().await
            && response.status().is_success()
            && let Ok(answer) = response.json::<OEmbed>().await
        {
            preview = from_oembed(answer);
        }
    }
    // Posts say all in their oEmbed answer; other pages fill what is missing from their own tags.
    let post = matches!(host.as_str(), "x.com" | "twitter.com" | "bsky.app");
    if !post
        && (preview.description.is_none() || preview.image.is_none() || preview.title.is_none())
        && let Ok(response) = client.get(parsed.clone()).send().await
        && response.status().is_success()
    {
        let base = response.url().clone();
        if let Ok(bytes) = response.bytes().await {
            let html = String::from_utf8_lossy(&bytes[..bytes.len().min(MAX_PAGE_BYTES)]);
            let page = from_meta(&html, &base);
            preview.title = preview.title.or(page.title);
            preview.description = preview.description.or(page.description);
            preview.image = preview.image.or(page.image);
            preview.site = preview.site.or(page.site);
        }
    }
    Ok(preview)
}

fn oembed_endpoint(host: &str) -> Option<&'static str> {
    Some(match host {
        "open.spotify.com" => "https://open.spotify.com/oembed",
        "youtube.com" | "youtu.be" | "m.youtube.com" => "https://www.youtube.com/oembed?format=json",
        "x.com" | "twitter.com" => "https://publish.twitter.com/oembed?omit_script=1&dnt=1",
        "bsky.app" => "https://embed.bsky.app/oembed",
        _ => return None,
    })
}

/// A post's oEmbed HTML is a blockquote: its first paragraph is the post's text.
fn from_oembed(answer: OEmbed) -> LinkPreview {
    let text = answer.html.as_deref().and_then(|html| {
        let start = html.find("<p")?;
        let body = &html[start..];
        let end = body.find("</p>").unwrap_or(body.len());
        Some(unescape(&strip_tags(
            &body[..end].replace("<br>", "\n").replace("<br/>", "\n"),
        )))
    });
    LinkPreview {
        title: answer.title.map(|t| unescape(&t)).filter(|t| !t.is_empty()),
        description: text.filter(|t| !t.is_empty()),
        image: answer.thumbnail_url.filter(|u| u.starts_with("https://")),
        author: answer.author_name.filter(|a| !a.is_empty()),
        site: answer.provider_name,
    }
}

/// The page's Open Graph tags, else its `<title>` and `description`.
fn from_meta(html: &str, base: &reqwest::Url) -> LinkPreview {
    let head = html.find("</head>").map_or(html, |end| &html[..end]);
    let lower = head.to_ascii_lowercase();
    let mut tags: HashMap<String, String> = HashMap::new();
    let mut rest = 0;
    while let Some(start) = lower[rest..].find("<meta") {
        let start = rest + start;
        let end = lower[start..].find('>').map_or(lower.len(), |e| start + e);
        let tag = &head[start..end];
        rest = end;
        let key = attr(tag, "property").or_else(|| attr(tag, "name"));
        if let (Some(key), Some(content)) = (key, attr(tag, "content")) {
            tags.entry(key.to_ascii_lowercase())
                .or_insert_with(|| unescape(content.trim()));
        }
    }
    let pick = |keys: &[&str]| {
        keys.iter()
            .find_map(|k| tags.get(*k).filter(|v| !v.is_empty()).cloned())
    };
    let title = pick(&["og:title", "twitter:title"]).or_else(|| {
        let start = lower.find("<title")?;
        let open = start + lower[start..].find('>')? + 1;
        let close = open + lower[open..].find("</title")?;
        Some(unescape(head[open..close].trim())).filter(|t| !t.is_empty())
    });
    let image = pick(&["og:image:secure_url", "og:image", "twitter:image", "twitter:image:src"])
        .and_then(|src| base.join(&src).ok())
        .filter(|u| u.scheme() == "https")
        .map(|u| u.to_string());
    LinkPreview {
        title,
        description: pick(&["og:description", "twitter:description", "description"]),
        image,
        author: pick(&["author"]),
        site: pick(&["og:site_name"]),
    }
}

/// An attribute's value in a tag, in double or single quotes.
fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let lower = tag.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find(name) {
        let at = from + at;
        from = at + name.len();
        if !lower[..at].ends_with(|c: char| c.is_whitespace()) {
            continue;
        }
        let after = lower[from..].trim_start();
        let Some(value) = after.strip_prefix('=') else { continue };
        let value = value.trim_start();
        let offset = lower.len() - value.len();
        let quote = value.chars().next()?;
        if quote != '"' && quote != '\'' {
            continue;
        }
        let len = value[1..].find(quote)?;
        return Some(&tag[offset + 1..offset + 1 + len]);
    }
    None
}

/// The few HTML entities titles and descriptions carry.
fn unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let Some(end) = rest[..rest.len().min(10)].find(';') else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let entity = &rest[1..end];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            "mdash" => Some('—'),
            "ndash" => Some('–'),
            "hellip" => Some('…'),
            _ => entity
                .strip_prefix("#x")
                .or_else(|| entity.strip_prefix("#X"))
                .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                .or_else(|| entity.strip_prefix('#').and_then(|n| n.parse().ok()))
                .and_then(char::from_u32),
        };
        match decoded {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// A place found on OpenStreetMap, for the map widget.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub lat: f64,
    pub lon: f64,
    /// The name as OpenStreetMap writes it, shortened to the place and its country.
    pub label: String,
}

#[derive(Deserialize)]
struct NominatimHit {
    lat: String,
    lon: String,
    display_name: String,
}

/// Finds a place by its name with OpenStreetMap's Nominatim, which needs no key; `None` when nothing matches.
#[tauri::command]
pub async fn geocode(place: String) -> Result<Option<Place>> {
    let query = place.trim();
    if query.is_empty() {
        return Ok(None);
    }
    let mut url = reqwest::Url::parse("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1")
        .map_err(|e| e.to_string())?;
    url.query_pairs_mut().append_pair("q", query);
    let client = reqwest::Client::builder()
        .user_agent("AVA Code (desktop app; profile map)")
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let hits: Vec<NominatimHit> = client
        .get(url)
        .send()
        .await
        .map_err(|_| "OpenStreetMap could not be reached.".to_owned())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    Ok(hits.into_iter().next().and_then(place_of))
}

fn place_of(hit: NominatimHit) -> Option<Place> {
    let parts: Vec<&str> = hit.display_name.split(',').map(str::trim).collect();
    let label = match parts.as_slice() {
        [] => String::new(),
        [one] => (*one).to_owned(),
        [first, .., last] => format!("{first}, {last}"),
    };
    Some(Place {
        lat: hit.lat.parse().ok()?,
        lon: hit.lon.parse().ok()?,
        label,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(id: &str, kind: &str) -> Block {
        Block {
            id: id.into(),
            kind: kind.into(),
            w: 9,
            h: 0,
            hidden: false,
            title: Some("  Hi  ".into()),
            url: None,
            text: None,
            icon: None,
            links: Vec::new(),
            image: None,
            items: Vec::new(),
            ..Block::default()
        }
    }

    #[test]
    fn keeps_stacks_flat() {
        let with = |blocks| {
            clean(Profile {
                blocks: Some(blocks),
                ..Profile::default()
            })
        };
        let mut stack = block("s", "stack");
        stack.items = vec![block("a", "music"), block("b", "map")];
        let kept = with(vec![stack.clone()]).unwrap().blocks.unwrap();
        assert_eq!(kept[0].items.len(), 2);
        assert_eq!(kept[0].items[0].title.as_deref(), Some("Hi"));
        // Ids are unique over the page, stacked widgets included.
        assert!(with(vec![stack.clone(), block("a", "note")]).is_err());
        // Stacks do not nest, and a section title stays on the page.
        let mut nested = stack.clone();
        nested.items.push(block("n", "stack"));
        assert!(with(vec![nested]).is_err());
        let mut titled = stack.clone();
        titled.items.push(block("h", "heading"));
        assert!(with(vec![titled]).is_err());
        // Only a stack keeps items.
        let mut note = block("x", "note");
        note.items = vec![block("y", "note")];
        assert!(with(vec![note]).unwrap().blocks.unwrap()[0].items.is_empty());
        let mut pic = block("p", "music");
        pic.image = Some("javascript:alert(1)".into());
        assert!(with(vec![pic]).is_err());
    }

    #[test]
    fn reads_a_page_preview() {
        let base = reqwest::Url::parse("https://halden.dev/blog/launch").unwrap();
        let html = r#"<html><head><title>Ignored</title>
            <meta property="og:title" content="Launch day at Halden &amp; co">
            <meta name='description' content='How we shipped the store.'>
            <meta property="og:image" content="/img/launch.png">
            <meta property="og:site_name" content="Halden"></head><body><meta property="og:title" content="no"></body>"#;
        let preview = from_meta(html, &base);
        assert_eq!(preview.title.as_deref(), Some("Launch day at Halden & co"));
        assert_eq!(preview.description.as_deref(), Some("How we shipped the store."));
        assert_eq!(preview.image.as_deref(), Some("https://halden.dev/img/launch.png"));
        assert_eq!(preview.site.as_deref(), Some("Halden"));
        let bare = from_meta("<head><title> Just a title </title></head>", &base);
        assert_eq!(bare.title.as_deref(), Some("Just a title"));
    }

    #[test]
    fn reads_a_post() {
        let preview = from_oembed(OEmbed {
            author_name: Some("Jules".into()),
            html: Some(
                r#"<blockquote class="twitter-tweet"><p lang="en">Shipped &quot;stacks&quot; today<br>finally</p>&mdash; Jules (@jules) <a href="https://x.com/jules/status/1">May 2</a></blockquote>"#
                    .into(),
            ),
            ..OEmbed::default()
        });
        assert_eq!(
            preview.description.as_deref(),
            Some("Shipped \"stacks\" today\nfinally")
        );
        assert_eq!(preview.author.as_deref(), Some("Jules"));
        assert_eq!(unescape("a &#39;b&#x27; &unknown; & c"), "a 'b' &unknown; & c");
    }

    #[test]
    fn shortens_a_place() {
        let place = place_of(NominatimHit {
            lat: "45.76".into(),
            lon: "4.83".into(),
            display_name: "Lyon, Métropole de Lyon, Rhône, Auvergne-Rhône-Alpes, France".into(),
        })
        .unwrap();
        assert_eq!(place.label, "Lyon, France");
        assert!((place.lat - 45.76).abs() < 1e-9);
    }

    #[test]
    fn cleans_a_profile() {
        let profile = clean(Profile {
            name: Some("  ".into()),
            headline: Some(" PM ".into()),
            columns: 9,
            blocks: Some(vec![block("a", "note")]),
            ..Profile::default()
        })
        .unwrap();
        assert_eq!(profile.name, None);
        assert_eq!(profile.headline.as_deref(), Some("PM"));
        assert_eq!(profile.columns, 4);
        let b = &profile.blocks.unwrap()[0];
        assert_eq!((b.w, b.h), (4, 1));
        assert_eq!(b.title.as_deref(), Some("Hi"));
    }

    #[test]
    fn keeps_the_widgets() {
        let with = |blocks| {
            clean(Profile {
                blocks: Some(blocks),
                ..Profile::default()
            })
        };
        let widgets: Vec<Block> = ["carousel", "level", "now", "ring", "quote"]
            .iter()
            .map(|kind| block(kind, kind))
            .collect();
        let kept = with(widgets).unwrap().blocks.unwrap();
        assert_eq!(kept.len(), 5);
        assert!(kept.iter().all(|b| (b.w, b.h) == (4, 1)));
        // A carousel's images are links: only web addresses are kept.
        let mut slides = block("c", "carousel");
        slides.links.push(Link {
            id: "1".into(),
            label: "Launch day".into(),
            url: "https://example.com/launch.png".into(),
            icon: None,
        });
        assert!(with(vec![slides.clone()]).is_ok());
        slides.links[0].url = "data:text/html,<script>".into();
        assert!(with(vec![slides]).is_err());
        assert!(with(vec![block("w", "widget")]).is_err());
    }

    #[test]
    fn refuses_bad_blocks() {
        let with = |blocks| {
            clean(Profile {
                blocks: Some(blocks),
                ..Profile::default()
            })
        };
        assert!(with(vec![block("a", "nope")]).is_err());
        assert!(with(vec![block("a", "note"), block("a", "note")]).is_err());
        let mut link = block("a", "link");
        link.url = Some("javascript:alert(1)".into());
        assert!(with(vec![link.clone()]).is_err());
        link.url = Some("mailto:me@example.com".into());
        assert!(with(vec![link.clone()]).is_ok());
        let mut repo = block("r", "repo");
        repo.url = Some("acme/store-web".into());
        assert!(with(vec![repo]).is_ok());
        let mut list = block("l", "links");
        list.links.push(Link {
            id: "1".into(),
            label: "x".into(),
            url: "file:///etc/passwd".into(),
            icon: None,
        });
        assert!(with(vec![list]).is_err());
    }

    #[test]
    fn loads_an_old_settings_file() {
        let profile: Profile = serde_json::from_str("{}").unwrap();
        assert_eq!(profile, Profile::default());
        assert_eq!(profile.columns, 4);
        assert_eq!(profile.layout, Layout::Split);
        assert!(profile.blocks.is_none());
    }

    #[test]
    fn cleans_a_home_layout() {
        let with = |blocks| {
            clean_home(HomeLayout {
                columns: 12,
                blocks: Some(blocks),
                ..HomeLayout::default()
            })
        };
        let kept = with(vec![block("g", "greeting"), block("n", "note")]).unwrap();
        assert_eq!(kept.columns, 6);
        let blocks = kept.blocks.unwrap();
        // Home is six columns wide; the page stays at four.
        assert_eq!((blocks[0].w, blocks[0].h), (6, 1));
        assert!(with(vec![block("x", "nope")]).is_err());
        // Home's own widgets stay on Home; the game's widgets go on both.
        let page = |blocks| {
            clean(Profile {
                blocks: Some(blocks),
                ..Profile::default()
            })
        };
        assert!(page(vec![block("a", "agents")]).is_err());
        assert!(page(vec![block("s", "streak"), block("h", "heatmap")]).is_ok());
        let old: HomeLayout = serde_json::from_str("{}").unwrap();
        assert_eq!(old, HomeLayout::default());
        assert_eq!(old.origin, Origin::User);
        let by_hermes: HomeLayout = serde_json::from_str(r#"{"origin":"hermes"}"#).unwrap();
        assert_eq!(by_hermes.origin, Origin::Agent);
    }

    #[test]
    fn cleans_a_project_pages_blocks() {
        let mut chart = block("c", "taskChart");
        chart.filter = serde_json::from_str(r#"{"statuses":["todo"],"tags":[],"doneWithin":14}"#).unwrap();
        chart.field = Some("service".into());
        chart.chart = Some("donut".into());
        let mut note = block("n", "note");
        note.field = Some("status".into());
        let mut blocks = vec![chart, note, block("a", "activity")];
        clean_page_blocks(&mut blocks, 6).unwrap();
        let filter = blocks[0].filter.as_ref().unwrap();
        assert!(filter.get("tags").is_none(), "an empty list is dropped");
        assert_eq!(filter["doneWithin"], 14);
        assert_eq!(blocks[0].w, 6);
        assert_eq!(blocks[1].field, None, "a note has no field");
        // Home's agents and the page's GitHub widgets are not a project's; the task blocks are only a project's.
        assert!(clean_page_blocks(&mut [block("x", "agents")], 6).is_err());
        assert!(clean_page_blocks(&mut [block("x", "stats")], 6).is_err());
        let page = |blocks| {
            clean(Profile {
                blocks: Some(blocks),
                ..Profile::default()
            })
        };
        assert!(page(vec![block("t", "taskList")]).is_err());
        let mut wrong = block("w", "taskChart");
        wrong.field = Some("mood".into());
        assert!(clean_page_blocks(&mut [wrong], 6).is_err());
        let mut odd = block("o", "taskList");
        odd.filter = serde_json::from_str(r#"{"colour":["red"]}"#).unwrap();
        assert!(clean_page_blocks(&mut [odd], 6).is_err());
        // The new fields stay out of a profile's JSON when unset.
        let json = serde_json::to_value(block("n", "note")).unwrap();
        assert!(json.get("filter").is_none());
    }

    /// Live check of the query with the GitHub CLI's token: `cargo test -- --ignored`.
    #[test]
    #[ignore = "network: needs `gh auth login`"]
    fn reads_the_profile_live() {
        let token = github::gh_token().unwrap();
        let answer: Answer =
            tauri::async_runtime::block_on(github::graphql(&github::client().unwrap(), &token, QUERY)).unwrap();
        let profile = build(answer.viewer);
        assert!(!profile.login.is_empty());
        assert!(profile.contributions.days.len() >= 365);
    }

    #[test]
    fn reads_a_graphql_answer() {
        let json = r##"{"viewer":{"login":"octo","name":"Octo","bio":" Builds things ","company":null,"location":"Paris",
        "websiteUrl":null,"twitterUsername":null,"isHireable":true,"createdAt":"2015-01-01T00:00:00Z",
        "url":"https://github.com/octo","avatarUrl":"https://a/b.png",
        "status":{"emojiHTML":"<div><g-emoji class=\"g-emoji\" alias=\"rocket\">🚀</g-emoji></div>","message":"Shipping"},
        "followers":{"totalCount":3},"following":{"totalCount":4},"gists":{"totalCount":1},
        "socialAccounts":{"nodes":[{"provider":"BLUESKY","displayName":"@octo","url":"https://bsky.app/profile/octo"}]},
        "organizations":{"nodes":[]},
        "pinnedItems":{"nodes":[{"name":"a","nameWithOwner":"octo/a","description":null,"url":"https://github.com/octo/a",
          "stargazerCount":5,"forkCount":1,"isPrivate":false,"pushedAt":null,"primaryLanguage":{"name":"Rust","color":"#dea584"}},{}]},
        "repositories":{"totalCount":2,"nodes":[
          {"name":"a","nameWithOwner":"octo/a","description":null,"url":"https://github.com/octo/a","stargazerCount":5,"forkCount":1,
           "isPrivate":false,"pushedAt":null,"primaryLanguage":null,
           "languages":{"edges":[{"size":100,"node":{"name":"Rust","color":"#dea584"}},{"size":10,"node":{"name":"Shell","color":null}}]}},
          {"name":"b","nameWithOwner":"octo/b","description":null,"url":"https://github.com/octo/b","stargazerCount":2,"forkCount":0,
           "isPrivate":true,"pushedAt":null,"primaryLanguage":null,
           "languages":{"edges":[{"size":50,"node":{"name":"Shell","color":null}}]}}]},
        "contributionsCollection":{"totalCommitContributions":10,"totalPullRequestContributions":2,"totalIssueContributions":1,
          "totalPullRequestReviewContributions":0,"restrictedContributionsCount":3,
          "contributionCalendar":{"totalContributions":16,"weeks":[{"contributionDays":[{"date":"2026-01-04","contributionCount":2}]}]},
          "commitContributionsByRepository":[{"contributions":{"totalCount":7},"repository":{"name":"b","nameWithOwner":"octo/b",
            "description":null,"url":"https://github.com/octo/b","stargazerCount":2,"forkCount":0,"isPrivate":true,"pushedAt":null,"primaryLanguage":null}}]}}}"##;
        let answer: Answer = serde_json::from_str(json).unwrap();
        let p = build(answer.viewer);
        assert_eq!(p.bio.as_deref(), Some("Builds things"));
        let status = p.status.unwrap();
        assert_eq!(status.emoji.as_deref(), Some("🚀"));
        assert_eq!(status.emoji_url, None);
        assert_eq!(
            image_src(
                r#"<div><img class="emoji" alt=":shipit:" src="https://github.githubassets.com/shipit.png"></div>"#
            )
            .as_deref(),
            Some("https://github.githubassets.com/shipit.png")
        );
        assert_eq!(p.stars, 7);
        assert_eq!(p.pinned.len(), 1, "the pinned gist (no repository fields) is left out");
        assert_eq!(p.top_repos.len(), 1, "private repositories stay off the top list");
        assert_eq!(p.languages[0].name, "Rust");
        assert_eq!(p.languages[1].bytes, 60);
        assert_eq!(p.active[0].commits, 7);
        assert_eq!(p.socials[0].provider, "bluesky");
        assert_eq!(p.contributions.days.len(), 1);
    }
}
