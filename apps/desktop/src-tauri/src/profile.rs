//! The user's page, opened from the avatar: what GitHub knows about the account (bio, status, contributions, pinned
//! and active repositories, languages, organisations, social accounts) and a layout of blocks the user arranges, in
//! the spirit of Bento and Linktree. The layout lives in `ava.json`; GitHub's part is read each time, through `gh`.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::cover::Banner;
use crate::github;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// Blocks the page knows how to draw. An unknown kind is refused, so a typo never lands in the file.
const KINDS: [&str; 22] = [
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
];
const MAX_BLOCKS: usize = 80;
const MAX_LINKS: usize = 40;
const MAX_COLUMNS: u8 = 4;
const MAX_ROWS: u8 = 3;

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
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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
        if blocks.len() > MAX_BLOCKS {
            return Err(format!("A page holds {MAX_BLOCKS} blocks at most."));
        }
        let mut ids = HashSet::new();
        for block in blocks.iter_mut() {
            if !KINDS.contains(&block.kind.as_str()) {
                return Err(format!("Unknown block “{}”.", block.kind));
            }
            if block.id.trim().is_empty() || !ids.insert(block.id.clone()) {
                return Err("Each block needs an id of its own.".to_owned());
            }
            block.w = block.w.clamp(1, MAX_COLUMNS);
            block.h = block.h.clamp(1, MAX_ROWS);
            block.title = trimmed(block.title.take());
            block.url = trimmed(block.url.take());
            if let Some(url) = &block.url
                && !(is_web(url) || url.starts_with("mailto:") || is_repo_path(url))
            {
                return Err(format!(
                    "“{url}” is not a web address (https://…) or an email link (mailto:…)."
                ));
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
        }
    }
    Ok(profile)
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
        }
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
