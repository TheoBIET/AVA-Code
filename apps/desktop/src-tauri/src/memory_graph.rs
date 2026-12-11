//! The memory vault as a graph: notes as nodes, `[[wikilinks]]` and Markdown links as edges, `#tags`, and a search over
//! names and contents. Read in one call, parsed here so the UI never reads every note itself.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use serde::Serialize;

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphNode {
    pub path: String,
    pub title: String,
    /// The project folder it lives in (`projects/<slug>/...`).
    pub project: Option<String>,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct GraphEdge {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultGraph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub title: String,
    /// The line that matched, when the match is in the contents.
    pub snippet: Option<String>,
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<(String, String)>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            walk(root, &path, out);
        } else if name.ends_with(".md") {
            let relative = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().into_owned();
            out.push((relative, fs::read_to_string(&path).unwrap_or_default()));
        }
    }
}

/// The text without fenced code blocks and inline code, where a `[[x]]` or `#x` is not a link or a tag.
fn without_code(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut fenced = false;
    for line in text.lines() {
        if line.trim_start().starts_with("```") || line.trim_start().starts_with("~~~") {
            fenced = !fenced;
            continue;
        }
        if fenced {
            continue;
        }
        let mut ticks = false;
        for c in line.chars() {
            if c == '`' {
                ticks = !ticks;
            } else if !ticks {
                out.push(c);
            }
        }
        out.push('\n');
    }
    out
}

/// The targets of the `[[wikilinks]]` (alias and heading taken off) and relative Markdown links to notes.
fn link_targets(text: &str, from: &str) -> Vec<String> {
    let text = without_code(text);
    let mut targets = Vec::new();
    let mut rest = text.as_str();
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("]]") else { break };
        let inner = &after[..end];
        if !inner.contains('\n') {
            let target = inner.split(['|', '#']).next().unwrap_or("").trim();
            if !target.is_empty() {
                targets.push(target.to_owned());
            }
        }
        rest = &after[end + 2..];
    }
    // `[label](path.md)`, relative to the note's folder.
    let mut rest = text.as_str();
    while let Some(start) = rest.find("](") {
        let after = &rest[start + 2..];
        let Some(end) = after.find(')') else { break };
        let href = after[..end].split('#').next().unwrap_or("").trim().replace("%20", " ");
        if href.ends_with(".md")
            && !href.contains("://")
            && let Some(joined) = join(from, &href)
        {
            targets.push(joined);
        }
        rest = &after[end + 1..];
    }
    targets
}

/// A link relative to the note's folder, with `.` and `..` resolved; `None` when it leaves the vault.
fn join(from: &str, href: &str) -> Option<String> {
    let mut parts: Vec<&str> = from.split('/').collect();
    parts.pop();
    for part in href.trim_start_matches('/').split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            p => parts.push(p),
        }
    }
    Some(parts.join("/"))
}

/// `#tag` words: a letter first, then letters, digits, `_`, `-` or `/`; not a heading (`# `), not inside a word or URL.
fn tags_of(text: &str) -> Vec<String> {
    let text = without_code(text);
    let mut tags: Vec<String> = Vec::new();
    for line in text.lines() {
        let chars: Vec<char> = line.chars().collect();
        for (i, &c) in chars.iter().enumerate() {
            if c != '#' || (i > 0 && !chars[i - 1].is_whitespace() && chars[i - 1] != '(') {
                continue;
            }
            let tag: String = chars[i + 1..]
                .iter()
                .take_while(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '/'))
                .collect();
            if tag.chars().next().is_some_and(char::is_alphabetic) && !tags.contains(&tag) {
                tags.push(tag);
            }
        }
    }
    tags
}

fn title_of(path: &str) -> String {
    path.rsplit('/')
        .next()
        .unwrap_or(path)
        .trim_end_matches(".md")
        .to_owned()
}

fn project_of(path: &str) -> Option<String> {
    let mut parts = path.split('/');
    (parts.next() == Some("projects"))
        .then(|| parts.next().map(str::to_owned))
        .flatten()
}

/// Which note a link names: a path (with or without `.md`) from the vault's root or the note's folder, else a note
/// name anywhere, the shortest path winning, as Obsidian does.
fn resolve(target: &str, from: &str, paths: &HashSet<&str>, names: &HashMap<String, Vec<&str>>) -> Option<String> {
    let with_ext = if target.ends_with(".md") {
        target.to_owned()
    } else {
        format!("{target}.md")
    };
    if paths.contains(with_ext.as_str()) {
        return Some(with_ext);
    }
    if let Some(near) = join(from, &with_ext)
        && paths.contains(near.as_str())
    {
        return Some(near);
    }
    let key = title_of(&with_ext).to_lowercase();
    let found = names.get(&key)?;
    let suffix = format!("/{}", with_ext.to_lowercase());
    found
        .iter()
        .filter(|p| !target.contains('/') || p.to_lowercase().ends_with(&suffix))
        .min_by_key(|p| p.len())
        .map(|p| (*p).to_owned())
}

pub(crate) fn build_graph(root: &Path) -> VaultGraph {
    let mut files = Vec::new();
    walk(root, root, &mut files);
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let paths: HashSet<&str> = files.iter().map(|(p, _)| p.as_str()).collect();
    let mut names: HashMap<String, Vec<&str>> = HashMap::new();
    for (path, _) in &files {
        names.entry(title_of(path).to_lowercase()).or_default().push(path);
    }
    let mut nodes = Vec::new();
    let mut edges: Vec<GraphEdge> = Vec::new();
    for (path, text) in &files {
        nodes.push(GraphNode {
            path: path.clone(),
            title: title_of(path),
            project: project_of(path),
            tags: tags_of(text),
        });
        for target in link_targets(text, path) {
            if let Some(to) = resolve(&target, path, &paths, &names) {
                let edge = GraphEdge { from: path.clone(), to };
                if edge.from != edge.to && !edges.contains(&edge) {
                    edges.push(edge);
                }
            }
        }
    }
    VaultGraph { nodes, edges }
}

pub(crate) fn search(root: &Path, query: &str) -> Vec<SearchHit> {
    let query = query.trim().to_lowercase();
    if query.is_empty() {
        return Vec::new();
    }
    let mut files = Vec::new();
    walk(root, root, &mut files);
    let mut by_name = Vec::new();
    let mut by_text = Vec::new();
    for (path, text) in files {
        let title = title_of(&path);
        if title.to_lowercase().contains(&query) || path.to_lowercase().contains(&query) {
            by_name.push(SearchHit {
                path,
                title,
                snippet: None,
            });
        } else if let Some(line) = text.lines().find(|l| l.to_lowercase().contains(&query)) {
            let snippet = line.trim().chars().take(140).collect();
            by_text.push(SearchHit {
                path,
                title,
                snippet: Some(snippet),
            });
        }
    }
    by_name.sort_by(|a, b| a.title.len().cmp(&b.title.len()).then(a.path.cmp(&b.path)));
    by_text.sort_by(|a, b| a.path.cmp(&b.path));
    by_name.extend(by_text);
    by_name.truncate(40);
    by_name
}

/// Every note, the links between them and their tags.
#[tauri::command]
pub async fn vault_graph(vault: String) -> Result<VaultGraph> {
    crate::github::blocking(move || Ok(build_graph(Path::new(&vault)))).await
}

/// Notes whose name or contents contain the query, names first.
#[tauri::command]
pub async fn vault_search(vault: String, query: String) -> Result<Vec<SearchHit>> {
    crate::github::blocking(move || Ok(search(Path::new(&vault), &query))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_wikilinks_markdown_links_and_tags() {
        let text = "See [[shared/MEMORY|index]] and [[notes/a#Heading]], [b](../b.md#x), `[[code]]` #infra\n# Title\n```\n[[fenced]] #no\n```";
        assert_eq!(
            link_targets(text, "projects/p/notes/n.md"),
            ["shared/MEMORY", "notes/a", "projects/p/b.md"]
        );
        assert_eq!(tags_of(text), ["infra"]);
    }

    #[test]
    fn resolves_by_path_then_by_name() {
        let all = ["shared/MEMORY.md", "projects/p/MEMORY.md", "projects/p/notes/a.md"];
        let paths: HashSet<&str> = all.into_iter().collect();
        let mut names: HashMap<String, Vec<&str>> = HashMap::new();
        for p in all {
            names.entry(title_of(p).to_lowercase()).or_default().push(p);
        }
        let go = |t: &str| resolve(t, "projects/p/x.md", &paths, &names);
        assert_eq!(go("shared/MEMORY").as_deref(), Some("shared/MEMORY.md"));
        assert_eq!(go("a").as_deref(), Some("projects/p/notes/a.md"));
        // A name beside the note wins over the same name elsewhere.
        assert_eq!(go("MEMORY").as_deref(), Some("projects/p/MEMORY.md"));
        assert_eq!(
            resolve("MEMORY", "journal/x.md", &paths, &names).as_deref(),
            Some("shared/MEMORY.md")
        );
        assert_eq!(go("missing"), None);
    }
}
