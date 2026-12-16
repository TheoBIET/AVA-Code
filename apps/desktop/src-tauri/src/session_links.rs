//! Multi-repo sessions, phase 2: a library of the session linked into the members that use it while the session
//! lives, so they run against the library's branch rather than the registry's version. Only mechanisms that change no
//! tracked file: a link in the consumer's `node_modules` (npm, pnpm, Yarn with a `node_modules` linker, Bun), an
//! editable install in its `.venv` (uv, else pip). A package manager with no such mechanism (Yarn Plug'n'Play, whose
//! `yarn link` writes `resolutions` into package.json) is not linked: the session says so and the agent is told how to
//! try by hand.
//!
//! Nothing is stored. Which member is a library of which comes from their manifests (`package.json`'s name and
//! dependencies, with its workspace packages; `pyproject.toml`'s), and whether it is linked from the disk. AVA links
//! what it can each time it lists the sessions, so a link an install replaced comes back, and undoes the links when the
//! library or the session goes. The session's folder gets an `AGENTS.md` (and a `CLAUDE.md` importing it) saying what
//! is linked, which the agent started there reads.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

use serde::Serialize;
use serde_json::Value;

use crate::logging::LogErr;
use crate::sessions::git;

/// Where a consumer's own copy of a linked package waits in its `node_modules`, to come back when the link goes.
const BACKUPS: &str = ".ava-links";
/// In a linked `.venv`: the version of each package installed before AVA's editable install, to put back.
const RECORD: &str = ".ava-links.json";
/// The session folder's note for its agent, and Claude Code's file that imports it.
const NOTE: &str = "AGENTS.md";
const CLAUDE_NOTE: &str = "CLAUDE.md";
const NOTE_MARK: &str = "<!-- Written by AVA";
const CLAUDE_IMPORT: &str = "@AGENTS.md\n";
/// How deep a JavaScript workspace's packages are looked for.
const WORKSPACE_DEPTH: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkKind {
    Node,
    Python,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkState {
    /// The consumer uses the library's folder.
    Linked,
    /// Not yet: the consumer's dependencies are not installed. AVA links it once they are.
    Pending,
    /// An editable install runs.
    Linking,
    /// It cannot be linked without changing a tracked file, or linking failed: `reason` says why.
    NotLinked,
}

/// A library of a multi-repo session and a member that uses it, as the session shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkView {
    /// The library's folder in the session (`libs/core`).
    pub library: String,
    /// The consumer's folder in the session, with the package's own folder in a workspace (`web/apps/site`).
    pub consumer: String,
    pub package: String,
    pub kind: LinkKind,
    /// The consumer's package manager: `pnpm`, `npm`, `yarn`, `bun`, `uv`, `pip`, `Yarn Plug'n'Play`…
    pub manager: String,
    pub state: LinkState,
    /// Why it is not linked (yet).
    pub reason: Option<String>,
    /// A command that links it by hand.
    pub by_hand: Option<String>,
}

/// A member of a multi-repo session: its folder in the session and its worktree.
#[derive(Debug, Clone)]
pub(crate) struct Member {
    pub folder: String,
    pub path: PathBuf,
}

/// A package of one member that another member depends on.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Pair {
    pub kind: LinkKind,
    pub package: String,
    pub library: String,
    pub library_root: PathBuf,
    /// The package's folder in the library's worktree (its root, or a workspace package's folder).
    pub library_dir: PathBuf,
    pub consumer: String,
    pub consumer_root: PathBuf,
    /// The folder whose manifest declares the dependency.
    pub consumer_dir: PathBuf,
}

/// A package a member holds: its name, its folder, and what it depends on (name, version spec).
struct Package {
    name: Option<String>,
    dir: PathBuf,
    deps: Vec<(String, String)>,
}

// ---------------------------------------------------------------------------------------------------------------
// Which member is a library of which

/// The libraries of the session and the members that use them, from their manifests. A dependency already on a local
/// path (`workspace:`, `link:`, `file:`, a Python path or URL) is left alone.
pub(crate) fn detect(members: &[Member]) -> Vec<Pair> {
    let mut pairs = Vec::new();
    for kind in [LinkKind::Node, LinkKind::Python] {
        let packages: Vec<(usize, Package)> = members
            .iter()
            .enumerate()
            .flat_map(|(i, m)| {
                let found = match kind {
                    LinkKind::Node => node_packages(&m.path),
                    LinkKind::Python => python_package(&m.path).into_iter().collect(),
                };
                found.into_iter().map(move |p| (i, p))
            })
            .collect();
        for (ci, consumer) in &packages {
            for (dep, spec) in &consumer.deps {
                if local_spec(spec) {
                    continue;
                }
                for (li, library) in &packages {
                    if li == ci || library.name.as_deref() != Some(dep.as_str()) {
                        continue;
                    }
                    let (c, l) = (&members[*ci], &members[*li]);
                    pairs.push(Pair {
                        kind,
                        package: dep.clone(),
                        library: l.folder.clone(),
                        library_root: l.path.clone(),
                        library_dir: library.dir.clone(),
                        consumer: label(c, &consumer.dir),
                        consumer_root: c.path.clone(),
                        consumer_dir: consumer.dir.clone(),
                    });
                }
            }
        }
    }
    pairs.sort();
    pairs.dedup();
    pairs
}

fn local_spec(spec: &str) -> bool {
    ["workspace:", "link:", "file:", "portal:"]
        .iter()
        .any(|p| spec.starts_with(p))
}

/// The member's folder, and the package's folder below it when it is a workspace package.
fn label(member: &Member, dir: &Path) -> String {
    match dir.strip_prefix(&member.path) {
        Ok(rel) if !rel.as_os_str().is_empty() => format!("{}/{}", member.folder, slashed(rel)),
        _ => member.folder.clone(),
    }
}

fn slashed(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

fn node_package(dir: &Path) -> Option<Package> {
    let json = read_json(&dir.join("package.json"))?;
    let name = json["name"].as_str().filter(|n| !n.is_empty()).map(str::to_owned);
    let deps = [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
    ]
    .iter()
    .filter_map(|k| json[*k].as_object())
    .flat_map(|o| o.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or("").to_owned())))
    .collect();
    Some(Package {
        name,
        dir: dir.to_path_buf(),
        deps,
    })
}

/// A repository's JavaScript packages: its root's, and its workspace's (`pnpm-workspace.yaml`, package.json's
/// `workspaces`).
fn node_packages(root: &Path) -> Vec<Package> {
    let top = node_package(root);
    let mut patterns = fs::read_to_string(root.join("pnpm-workspace.yaml"))
        .map(|yaml| crate::manifest::yaml_list(&yaml, "packages"))
        .unwrap_or_default();
    if patterns.is_empty()
        && let Some(json) = read_json(&root.join("package.json"))
        && let Some(list) = json["workspaces"]
            .as_array()
            .or_else(|| json["workspaces"]["packages"].as_array())
    {
        patterns = list.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect();
    }
    let mut out: Vec<Package> = top.into_iter().collect();
    if patterns.is_empty() {
        return out;
    }
    let (exclude, include): (Vec<&String>, Vec<&String>) = patterns.iter().partition(|p| p.starts_with('!'));
    let clean = |p: &str| p.trim_start_matches("./").trim_end_matches('/').to_owned();
    for rel in package_folders(root, Path::new(""), WORKSPACE_DEPTH) {
        let rel = slashed(&rel);
        if include.iter().any(|p| crate::manifest::glob(&clean(p), &rel))
            && !exclude.iter().any(|p| crate::manifest::glob(&clean(&p[1..]), &rel))
            && let Some(package) = node_package(&root.join(&rel))
        {
            out.push(package);
        }
    }
    out
}

/// The folders below `root` (relative to it) that hold a `package.json`, down to `depth`, outside `node_modules` and
/// hidden folders.
fn package_folders(root: &Path, rel: &Path, depth: usize) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if depth == 0 {
        return out;
    }
    let Ok(entries) = fs::read_dir(root.join(rel)) else {
        return out;
    };
    let mut dirs: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| e.file_name())
        .filter(|n| {
            let n = n.to_string_lossy();
            !n.starts_with('.') && n != "node_modules"
        })
        .map(|n| rel.join(n))
        .collect();
    dirs.sort();
    for dir in dirs {
        if root.join(&dir).join("package.json").is_file() {
            out.push(dir.clone());
        }
        out.extend(package_folders(root, &dir, depth - 1));
    }
    out
}

/// A Python name as packaging compares them (PEP 503): lowercase, runs of `-`, `_` and `.` made one `-`.
pub(crate) fn normalize(name: &str) -> String {
    let mut out = String::new();
    for c in name.trim().chars() {
        if matches!(c, '-' | '_' | '.') {
            if !out.ends_with('-') {
                out.push('-');
            }
        } else {
            out.extend(c.to_lowercase());
        }
    }
    out
}

/// The name a requirement asks for (`core-lib[extra]>=1; python_version>'3'`), or `None` for a direct reference
/// (`core @ file:///…`), which points somewhere already.
fn requirement(text: &str) -> Option<String> {
    if text.contains(" @ ") || (text.contains('@') && text.contains("://")) {
        return None;
    }
    let name = text
        .trim()
        .split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')))
        .next()?;
    (!name.is_empty()).then(|| normalize(name))
}

/// A repository's Python package, from its root's `pyproject.toml`: PEP 621's or Poetry's name, and every dependency
/// it declares (the project's, its extras', its dependency groups', uv's and Poetry's dev ones).
fn python_package(root: &Path) -> Option<Package> {
    let toml: toml::Table = fs::read_to_string(root.join("pyproject.toml")).ok()?.parse().ok()?;
    let project = toml.get("project");
    let tool = toml.get("tool");
    let poetry = tool.and_then(|t| t.get("poetry"));
    let name = project
        .and_then(|p| p.get("name"))
        .or_else(|| poetry.and_then(|p| p.get("name")))
        .and_then(|v| v.as_str())
        .map(normalize);
    let mut deps: Vec<String> = Vec::new();
    let mut list = |value: Option<&toml::Value>| {
        for item in value.and_then(|v| v.as_array()).into_iter().flatten() {
            deps.extend(item.as_str().and_then(requirement));
        }
    };
    list(project.and_then(|p| p.get("dependencies")));
    for table in [
        project.and_then(|p| p.get("optional-dependencies")),
        toml.get("dependency-groups"),
    ] {
        for (_, value) in table.and_then(|t| t.as_table()).into_iter().flatten() {
            list(Some(value));
        }
    }
    list(tool.and_then(|t| t.get("uv")).and_then(|u| u.get("dev-dependencies")));
    let mut poetry_tables: Vec<&toml::Value> = ["dependencies", "dev-dependencies"]
        .iter()
        .filter_map(|k| poetry.and_then(|p| p.get(*k)))
        .collect();
    for (_, group) in poetry
        .and_then(|p| p.get("group"))
        .and_then(|g| g.as_table())
        .into_iter()
        .flatten()
    {
        poetry_tables.extend(group.get("dependencies"));
    }
    for table in poetry_tables.into_iter().filter_map(|t| t.as_table()) {
        for (key, value) in table {
            // `{ path = "../core" }`, `{ git = … }`: somewhere already.
            let local = value
                .as_table()
                .is_some_and(|t| ["path", "git", "url"].iter().any(|k| t.contains_key(*k)));
            if key != "python" && !local {
                deps.push(normalize(key));
            }
        }
    }
    Some(Package {
        name,
        dir: root.to_path_buf(),
        deps: deps.into_iter().map(|d| (d, String::new())).collect(),
    })
}

// ---------------------------------------------------------------------------------------------------------------
// Linking

/// Links what can be linked in the session and says where each pair stands; writes the session folder's note for its
/// agent. Editable installs run in the background: a pair shows `linking` until the next listing.
pub(crate) fn reconcile(group_path: &Path, branch: &str, members: &[Member]) -> Vec<LinkView> {
    reconcile_with(group_path, branch, members, true)
}

/// Held while links in `node_modules` are made or undone: the sessions are listed from several views at once, and two
/// listings linking the same package would put AVA's own link aside as the consumer's copy, losing it.
static NODE_LINKS: Mutex<()> = Mutex::new(());
/// Held while an editable install, or its undoing, runs: one at a time, so two libraries going into one environment
/// neither run their installers together nor lose each other's line in its record.
static PYTHON_INSTALLS: Mutex<()> = Mutex::new(());

fn hold(lock: &Mutex<()>) -> std::sync::MutexGuard<'_, ()> {
    lock.lock().unwrap_or_else(|e| e.into_inner())
}

/// `act` false only reads: nothing is linked and no install starts.
fn reconcile_with(group_path: &Path, branch: &str, members: &[Member], act: bool) -> Vec<LinkView> {
    let _held = hold(&NODE_LINKS);
    let views: Vec<LinkView> = detect(members)
        .iter()
        .map(|pair| match pair.kind {
            LinkKind::Node => node_link(pair, act),
            LinkKind::Python => python_link(pair, act),
        })
        .collect();
    write_note(group_path, branch, members, &views);
    views
}

/// Undoes the links of `pairs`, whose library (or whole session) is going: the consumer's own copy comes back.
pub(crate) fn undo(pairs: &[Pair]) {
    for pair in pairs {
        match pair.kind {
            LinkKind::Node => undo_node(pair),
            LinkKind::Python => undo_python(pair),
        }
    }
}

fn view(pair: &Pair, manager: &str, state: LinkState, reason: Option<String>, by_hand: Option<String>) -> LinkView {
    LinkView {
        library: pair.library.clone(),
        consumer: pair.consumer.clone(),
        package: pair.package.clone(),
        kind: pair.kind,
        manager: manager.to_owned(),
        state,
        reason,
        by_hand,
    }
}

/// `path` quoted for a shell when it needs it.
fn quote(path: &Path) -> String {
    let text = path.to_string_lossy();
    if text.chars().all(|c| c.is_ascii_alphanumeric() || "/._-@+~".contains(c)) {
        text.into_owned()
    } else {
        format!("'{}'", text.replace('\'', r"'\''"))
    }
}

/// Git ignores `path` in the repository at `root`: what is written there stays out of commits.
fn ignored(root: &Path, path: &Path) -> bool {
    let rel = path.strip_prefix(root).unwrap_or(path);
    git(root, &["check-ignore", "-q", &rel.to_string_lossy()]).is_ok()
}

// Node

/// The consumer's package manager, and whether it installs into `node_modules` (Yarn Plug'n'Play does not).
fn node_manager(root: &Path) -> (&'static str, bool) {
    let has = |f: &str| root.join(f).exists();
    let declared = read_json(&root.join("package.json"))
        .and_then(|j| j["packageManager"].as_str().map(str::to_owned))
        .unwrap_or_default();
    if has("pnpm-lock.yaml") || declared.starts_with("pnpm@") {
        return ("pnpm", true);
    }
    if has("bun.lock") || has("bun.lockb") || declared.starts_with("bun@") {
        return ("bun", true);
    }
    if has("yarn.lock") || declared.starts_with("yarn@") {
        let berry = has(".yarnrc.yml") || (declared.starts_with("yarn@") && !declared.starts_with("yarn@1."));
        if !berry {
            return ("yarn", true);
        }
        let linker = fs::read_to_string(root.join(".yarnrc.yml"))
            .unwrap_or_default()
            .lines()
            .find_map(|l| {
                l.trim()
                    .strip_prefix("nodeLinker:")
                    .map(|v| v.trim().trim_matches(['"', '\'']).to_owned())
            });
        return match linker.as_deref() {
            Some("node-modules" | "pnpm") => ("yarn", true),
            _ => ("Yarn Plug'n'Play", false),
        };
    }
    ("npm", true)
}

/// The `node_modules` folders the consumer's package resolves from: its own, then its repository's (hoisted).
fn node_modules_dirs(pair: &Pair) -> Vec<PathBuf> {
    let mut dirs = vec![pair.consumer_dir.join("node_modules")];
    if pair.consumer_dir != pair.consumer_root {
        dirs.push(pair.consumer_root.join("node_modules"));
    }
    dirs
}

/// Where the link goes: the package's entry in the first `node_modules` that has it, else in the first there is.
fn node_target(pair: &Pair) -> Option<PathBuf> {
    let present: Vec<PathBuf> = node_modules_dirs(pair).into_iter().filter(|d| d.is_dir()).collect();
    present
        .iter()
        .map(|d| d.join(&pair.package))
        .find(|t| fs::symlink_metadata(t).is_ok())
        .or_else(|| present.first().map(|d| d.join(&pair.package)))
}

fn backup_of(target: &Path, package: &str) -> Option<PathBuf> {
    let mut node_modules = target.parent()?;
    while node_modules.file_name().is_some_and(|n| n != "node_modules") {
        node_modules = node_modules.parent()?;
    }
    Some(node_modules.join(BACKUPS).join(package.replace('/', "+")))
}

fn node_link(pair: &Pair, act: bool) -> LinkView {
    let (manager, linkable) = node_manager(&pair.consumer_root);
    let library = quote(&pair.library_dir);
    if !linkable {
        let hand = format!("(cd {} && yarn link {library})", quote(&pair.consumer_dir));
        return view(
            pair,
            manager,
            LinkState::NotLinked,
            Some(format!(
                "{} installs with Yarn Plug'n'Play: no node_modules to link into, and `yarn link` writes resolutions \
                 into package.json. Try it by hand, then `yarn unlink` and keep package.json and yarn.lock out of \
                 your commits.",
                pair.consumer
            )),
            Some(hand),
        );
    }
    let Some(target) = node_target(pair) else {
        let target = pair.consumer_dir.join("node_modules").join(&pair.package);
        let hand = format!(
            "(cd {} && {manager} install) && rm -rf {t} && ln -s {library} {t}",
            quote(&pair.consumer_root),
            t = quote(&target)
        );
        return view(
            pair,
            manager,
            LinkState::Pending,
            Some(format!(
                "{}'s dependencies are not installed yet: AVA links {} once they are ({manager} install).",
                pair.consumer, pair.library
            )),
            Some(hand),
        );
    };
    let hand = format!("rm -rf {t} && ln -s {library} {t}", t = quote(&target));
    if fs::read_link(&target).is_ok_and(|to| to == pair.library_dir) {
        return view(pair, manager, LinkState::Linked, None, Some(hand));
    }
    if !ignored(&pair.consumer_root, &target) {
        return view(
            pair,
            manager,
            LinkState::NotLinked,
            Some(format!(
                "node_modules is not ignored by git in {}: a link there could be committed.",
                pair.consumer
            )),
            Some(hand),
        );
    }
    if !act {
        return view(pair, manager, LinkState::Pending, None, Some(hand));
    }
    match link_node(&target, &pair.library_dir, &pair.package) {
        Ok(()) => view(pair, manager, LinkState::Linked, None, Some(hand)),
        Err(e) => view(
            pair,
            manager,
            LinkState::NotLinked,
            Some(format!("Could not link it: {e}")),
            Some(hand),
        ),
    }
}

/// Puts the consumer's own entry aside (a folder npm installed, pnpm's link) and links the library's folder there.
fn link_node(target: &Path, library: &Path, package: &str) -> Result<(), String> {
    if fs::read_link(target).is_ok_and(|to| to == library) {
        // Linked already: AVA's own link is never put aside as the consumer's copy.
        return Ok(());
    }
    if fs::symlink_metadata(target).is_ok() {
        let backup = backup_of(target, package).ok_or("no node_modules above it")?;
        remove_any(&backup);
        if let Some(parent) = backup.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::rename(target, &backup).map_err(|e| e.to_string())?;
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    symlink(library, target)
}

#[cfg(unix)]
fn symlink(from: &Path, at: &Path) -> Result<(), String> {
    std::os::unix::fs::symlink(from, at).map_err(|e| e.to_string())
}

#[cfg(not(unix))]
fn symlink(_from: &Path, _at: &Path) -> Result<(), String> {
    Err("links are made on macOS and Linux only".into())
}

/// A file, a link or a folder, whichever it is.
fn remove_any(path: &Path) {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => {
            let _ = fs::remove_dir_all(path);
        }
        Ok(_) => {
            let _ = fs::remove_file(path);
        }
        Err(_) => {}
    }
}

fn undo_node(pair: &Pair) {
    let _held = hold(&NODE_LINKS);
    for dir in node_modules_dirs(pair) {
        let target = dir.join(&pair.package);
        if !fs::read_link(&target).is_ok_and(|to| to == pair.library_dir) {
            continue;
        }
        fs::remove_file(&target).log_err(format!("could not unlink {}", target.display()));
        if let Some(backup) = backup_of(&target, &pair.package).filter(|b| fs::symlink_metadata(b).is_ok()) {
            fs::rename(&backup, &target).log_err(format!("could not put back {}", target.display()));
        }
    }
}

// Python

/// The consumer's virtual environment in its folder: `.venv`, else `venv`.
fn venv_of(root: &Path) -> Option<PathBuf> {
    [".venv", "venv"]
        .iter()
        .map(|n| root.join(n))
        .find(|v| v.join("pyvenv.cfg").is_file())
}

fn site_packages(venv: &Path) -> Vec<PathBuf> {
    let mut out = vec![venv.join("Lib").join("site-packages")];
    if let Ok(entries) = fs::read_dir(venv.join("lib")) {
        out.extend(
            entries
                .flatten()
                .filter(|e| e.file_name().to_string_lossy().starts_with("python"))
                .map(|e| e.path().join("site-packages")),
        );
    }
    out.into_iter().filter(|p| p.is_dir()).collect()
}

/// A package installed in a virtual environment: its metadata folder, version, and the folder it is installed from in
/// editable mode.
#[derive(Debug, Clone, PartialEq)]
struct Installed {
    dist_info: PathBuf,
    version: String,
    editable_at: Option<PathBuf>,
}

fn installed(venv: &Path, package: &str) -> Option<Installed> {
    for site in site_packages(venv) {
        for entry in fs::read_dir(&site).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some((dist, version)) = name.strip_suffix(".dist-info").and_then(|n| n.split_once('-')) else {
                continue;
            };
            if normalize(dist) != package {
                continue;
            }
            let editable_at = read_json(&entry.path().join("direct_url.json"))
                .filter(|j| j["dir_info"]["editable"].as_bool() == Some(true))
                .and_then(|j| {
                    j["url"]
                        .as_str()
                        .and_then(|u| u.strip_prefix("file://"))
                        .map(percent_decode)
                })
                .map(PathBuf::from);
            return Some(Installed {
                dist_info: entry.path(),
                version: version.to_owned(),
                editable_at,
            });
        }
    }
    None
}

/// The same folder, through a link in its path or not (`/tmp` is `/private/tmp` on macOS).
/// Either may be gone (a library undone after its worktree was removed): its nearest folder still there is resolved.
fn same(a: &Path, b: &Path) -> bool {
    a == b || resolved(a) == resolved(b)
}

/// `path` with its links resolved, as far up as it still exists.
fn resolved(path: &Path) -> PathBuf {
    let mut rest = Vec::new();
    let mut at = path;
    loop {
        if let Ok(real) = fs::canonicalize(at) {
            return rest.iter().rev().fold(real, |p, name| p.join(name));
        }
        match (at.parent(), at.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_owned());
                at = parent;
            }
            _ => return path.to_path_buf(),
        }
    }
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: u8| (b as char).to_digit(16);
        if bytes[i] == b'%'
            && let (Some(Some(h)), Some(Some(l))) =
                (bytes.get(i + 1).map(|b| hex(*b)), bytes.get(i + 2).map(|b| hex(*b)))
        {
            out.push((h * 16 + l) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// How packages go into the environment: uv when the environment is uv's (or has no pip), else its own pip.
#[derive(Debug, Clone)]
struct Installer {
    manager: &'static str,
    program: PathBuf,
    install: Vec<OsString>,
    uninstall: Vec<OsString>,
}

fn installer(venv: &Path, root: &Path) -> Option<Installer> {
    let python = venv.join("bin").join("python");
    let by_uv = fs::read_to_string(venv.join("pyvenv.cfg"))
        .is_ok_and(|c| c.lines().any(|l| l.trim_start().starts_with("uv ")))
        || root.join("uv.lock").exists();
    let has_pip = site_packages(venv).iter().any(|s| s.join("pip").is_dir());
    let os = |list: &[&str]| list.iter().map(OsString::from).collect::<Vec<_>>();
    match crate::agents::find_program("uv") {
        Some(uv) if by_uv || !has_pip => {
            let with = |verb: &str| {
                let mut args = os(&["pip", verb, "--python"]);
                args.push(python.clone().into_os_string());
                args
            };
            Some(Installer {
                manager: "uv",
                program: uv,
                install: with("install"),
                uninstall: with("uninstall"),
            })
        }
        _ if has_pip => Some(Installer {
            manager: "pip",
            program: python,
            install: os(&["-m", "pip", "install"]),
            uninstall: os(&["-m", "pip", "uninstall", "-y"]),
        }),
        _ => None,
    }
}

/// An editable install that ran, or failed for an environment as it was: not tried again until it changes.
#[derive(Debug, Clone)]
enum Attempt {
    Running,
    Failed { reason: String, signature: Signature },
}

/// What the environment's copy of the package looks like: an install or a `uv sync` changes it.
type Signature = Option<(PathBuf, Option<SystemTime>)>;

fn signature(found: Option<&Installed>) -> Signature {
    found.map(|i| {
        (
            i.dist_info.clone(),
            fs::metadata(&i.dist_info).and_then(|m| m.modified()).ok(),
        )
    })
}

static ATTEMPTS: LazyLock<Mutex<HashMap<(PathBuf, String), Attempt>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn python_hand(pair: &Pair) -> String {
    let (consumer, library) = (quote(&pair.consumer_root), quote(&pair.library_dir));
    if pair.consumer_root.join("poetry.lock").exists() && !pair.consumer_root.join("uv.lock").exists() {
        format!("(cd {consumer} && poetry run pip install -e {library})")
    } else if crate::agents::find_program("uv").is_some() || pair.consumer_root.join("uv.lock").exists() {
        format!("(cd {consumer} && uv pip install -e {library})")
    } else {
        format!("(cd {consumer} && .venv/bin/python -m pip install -e {library})")
    }
}

fn python_link(pair: &Pair, act: bool) -> LinkView {
    let hand = Some(python_hand(pair));
    let Some(venv) = venv_of(&pair.consumer_root) else {
        return view(
            pair,
            "Python",
            LinkState::Pending,
            Some(format!(
                "{} has no .venv yet: once its environment is made (uv sync, or python -m venv .venv), AVA installs \
                 {} in it. An environment kept elsewhere (Poetry's default) is not linked: use the command.",
                pair.consumer, pair.library
            )),
            hand,
        );
    };
    let found = installed(&venv, &pair.package);
    let tool = installer(&venv, &pair.consumer_root);
    let manager = tool.as_ref().map_or("Python", |t| t.manager);
    if found
        .as_ref()
        .and_then(|i| i.editable_at.as_deref())
        .is_some_and(|at| same(at, &pair.library_dir))
    {
        return view(pair, manager, LinkState::Linked, None, hand);
    }
    if !ignored(&pair.consumer_root, &venv.join("pyvenv.cfg")) {
        return view(
            pair,
            manager,
            LinkState::NotLinked,
            Some(format!(
                "{}'s {} is not ignored by git: an install there could be committed.",
                pair.consumer,
                venv.file_name().unwrap_or_default().to_string_lossy()
            )),
            hand,
        );
    }
    let Some(tool) = tool else {
        return view(
            pair,
            manager,
            LinkState::NotLinked,
            Some(format!(
                "Neither uv nor pip can install into {}'s environment.",
                pair.consumer
            )),
            hand,
        );
    };
    let key = (venv.clone(), pair.package.clone());
    let sig = signature(found.as_ref());
    let mut attempts = ATTEMPTS.lock().unwrap_or_else(|e| e.into_inner());
    match attempts.get(&key) {
        Some(Attempt::Running) => return view(pair, manager, LinkState::Linking, None, hand),
        Some(Attempt::Failed { reason, signature }) if *signature == sig => {
            return view(pair, manager, LinkState::NotLinked, Some(reason.clone()), hand);
        }
        _ => {}
    }
    if !act {
        return view(pair, manager, LinkState::Pending, None, hand);
    }
    attempts.insert(key.clone(), Attempt::Running);
    drop(attempts);
    let job = pair.clone();
    std::thread::spawn(move || {
        let done = {
            let _held = hold(&PYTHON_INSTALLS);
            // What another install left meanwhile, not what this listing saw.
            let before = installed(&venv, &job.package);
            install_editable(&job, &venv, &tool, before.as_ref()).and_then(|()| {
                // An installer that does not record an editable install the standard way (an old setuptools' egg-link)
                // would be installed again at each listing: it counts as failed.
                let ours = installed(&venv, &job.package)
                    .and_then(|i| i.editable_at)
                    .is_some_and(|at| same(&at, &job.library_dir));
                if ours {
                    Ok(())
                } else {
                    Err(format!(
                        "{} installed it, but not as an editable install AVA can see (an older setuptools?)",
                        tool.manager
                    ))
                }
            })
        };
        let mut attempts = ATTEMPTS.lock().unwrap_or_else(|e| e.into_inner());
        match done {
            Ok(()) => {
                attempts.remove(&key);
            }
            Err(reason) => {
                eprintln!("ava: could not link {} into {}: {reason}", job.library, job.consumer);
                let signature = signature(installed(&venv, &job.package).as_ref());
                attempts.insert(key, Attempt::Failed { reason, signature });
            }
        }
    });
    view(pair, manager, LinkState::Linking, None, hand)
}

fn read_record(venv: &Path) -> BTreeMap<String, Option<String>> {
    read_json(&venv.join(RECORD))
        .and_then(|j| serde_json::from_value(j).ok())
        .unwrap_or_default()
}

fn write_record(venv: &Path, record: &BTreeMap<String, Option<String>>) {
    let path = venv.join(RECORD);
    if record.is_empty() {
        let _ = fs::remove_file(path);
    } else if let Ok(text) = serde_json::to_string_pretty(record) {
        fs::write(&path, text).log_err(format!("could not write {}", path.display()));
    }
}

fn run(tool: &Installer, cwd: &Path, args: &[OsString]) -> Result<(), String> {
    let output = crate::wsl::Command::new(&tool.program)
        .args(args)
        .current_dir(cwd)
        .output()
        .map_err(|e| format!("{} did not run: {e}", tool.manager))?;
    if output.status.success() {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&output.stderr);
        let last = err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
        Err(format!("{} failed: {last}", tool.manager))
    }
}

/// Untracked `*.egg-info` folders in the library's worktree: a setuptools build leaves one, which a commit would
/// carry.
fn egg_info(root: &Path) -> Vec<PathBuf> {
    let listed = git(root, &["ls-files", "--others", "--exclude-standard", "--directory"]).unwrap_or_default();
    listed
        .lines()
        .map(|l| l.trim_end_matches('/'))
        .filter(|l| l.ends_with(".egg-info"))
        .map(|l| root.join(l))
        .collect()
}

/// The library installed in editable mode into the consumer's environment, run at the consumer's folder (where uv
/// reads its index settings); what was installed before is recorded to come back.
fn install_editable(pair: &Pair, venv: &Path, tool: &Installer, before: Option<&Installed>) -> Result<(), String> {
    let ours = before
        .and_then(|i| i.editable_at.as_deref())
        .is_some_and(|at| same(at, &pair.library_dir));
    if !ours {
        let mut record = read_record(venv);
        record.insert(pair.package.clone(), before.map(|i| i.version.clone()));
        write_record(venv, &record);
    }
    let eggs = egg_info(&pair.library_root);
    let mut args = tool.install.clone();
    args.extend([OsString::from("-e"), pair.library_dir.clone().into_os_string()]);
    run(tool, &pair.consumer_root, &args)?;
    for made in egg_info(&pair.library_root).into_iter().filter(|e| !eggs.contains(e)) {
        let _ = fs::remove_dir_all(made);
    }
    Ok(())
}

fn undo_python(pair: &Pair) {
    let _held = hold(&PYTHON_INSTALLS);
    let Some(venv) = venv_of(&pair.consumer_root) else {
        return;
    };
    let ours = installed(&venv, &pair.package)
        .and_then(|i| i.editable_at)
        .is_some_and(|at| same(&at, &pair.library_dir));
    let Some(tool) = installer(&venv, &pair.consumer_root).filter(|_| ours) else {
        return;
    };
    let mut record = read_record(&venv);
    let mut args = match record.remove(&pair.package).flatten() {
        Some(version) => {
            let mut args = tool.install.clone();
            args.push(format!("{}=={version}", pair.package).into());
            args
        }
        None => {
            let mut args = tool.uninstall.clone();
            args.push(pair.package.clone().into());
            args
        }
    };
    if run(&tool, &pair.consumer_root, &args).is_err() {
        // The registry's version could not come back: at least no install points at a folder that is gone.
        args = tool.uninstall.clone();
        args.push(pair.package.clone().into());
        run(&tool, &pair.consumer_root, &args).log_err(format!("could not unlink {}", pair.package));
    }
    write_record(&venv, &record);
}

// ---------------------------------------------------------------------------------------------------------------
// The agent's note

/// What the agent at the session's folder is told about its links; `None` when nothing is a library of another member.
fn note(branch: &str, members: &[Member], links: &[LinkView]) -> Option<String> {
    if links.is_empty() {
        return None;
    }
    let folders: Vec<&str> = members.iter().map(|m| m.folder.as_str()).collect();
    let mut text = format!(
        "{NOTE_MARK} for this multi-repo session, rewritten as its links change. -->\n\
         # Linked libraries\n\n\
         This folder is an AVA multi-repo session: one git worktree per repository ({}), all on branch `{branch}`. \
         Commit in each repository you change and open one pull request per repository.\n\n\
         While the session lives, AVA links a library of the session into the repositories that use it, so they run \
         against its branch rather than the registry's version. It only uses what no commit carries: a link in \
         `node_modules`, an editable install in `.venv`. Never point a manifest or a lock file at a library's folder \
         (`link:`, `file:`, a path dependency): that would reach a commit.\n\n",
        folders.join(", ")
    );
    for link in links {
        let state = match link.state {
            LinkState::Linked => format!("linked ({})", link.manager),
            LinkState::Linking => format!("being installed ({})", link.manager),
            LinkState::Pending => "not linked yet".to_owned(),
            LinkState::NotLinked => "not linked".to_owned(),
        };
        text.push_str(&format!(
            "- `{}` from {} in {}: {state}.",
            link.package, link.library, link.consumer
        ));
        if let Some(reason) = &link.reason {
            text.push_str(&format!(" {reason}"));
        }
        if let Some(hand) = &link.by_hand {
            text.push_str(&format!(" By hand: `{hand}`"));
        }
        text.push('\n');
    }
    text.push_str(
        "\nReinstalling a consumer's dependencies (`pnpm install`, `uv sync`) replaces its link: AVA puts it back \
         within a minute while it runs, or run the command above. A JavaScript library is used through what it builds \
         (its package.json's `main` or `exports`): build it after a change, with its own dependencies installed in \
         its folder. AVA undoes the links when the library or the session goes.\n",
    );
    Some(text)
}

/// Writes the note in the session's folder when it changed (never over a file AVA did not write), with a `CLAUDE.md`
/// that imports it; takes both away when there is nothing to say.
fn write_note(group_path: &Path, branch: &str, members: &[Member], links: &[LinkView]) {
    if !group_path.is_dir() {
        return;
    }
    let path = group_path.join(NOTE);
    let claude = group_path.join(CLAUDE_NOTE);
    let current = fs::read_to_string(&path).ok();
    let ours = current.as_deref().is_none_or(|t| t.starts_with(NOTE_MARK));
    if !ours {
        return;
    }
    match note(branch, members, links) {
        Some(text) => {
            if current.as_deref() != Some(text.as_str()) {
                fs::write(&path, text).log_err(format!("could not write {}", path.display()));
            }
            if !claude.exists() {
                fs::write(&claude, CLAUDE_IMPORT).log_err(format!("could not write {}", claude.display()));
            }
        }
        None if current.is_some() => {
            let _ = fs::remove_file(&path);
            if fs::read_to_string(&claude).is_ok_and(|t| t == CLAUDE_IMPORT) {
                let _ = fs::remove_file(&claude);
            }
        }
        None => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repos::tests::git as run_git;

    /// A temp session folder of small git repositories, each ignoring `node_modules` and `.venv`.
    struct Session {
        dir: PathBuf,
    }

    impl Session {
        fn new() -> Self {
            let tmp = fs::canonicalize(std::env::temp_dir()).unwrap();
            let dir = tmp.join(format!("ava-links-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            Self { dir }
        }

        /// A repository at `folder` with `files` committed.
        fn repo(&self, folder: &str, files: &[(&str, &str)]) -> Member {
            let path = self.dir.join(folder);
            fs::create_dir_all(&path).unwrap();
            run_git(&path, &["init", "--quiet", "-b", "main"]);
            for (name, text) in files {
                let file = path.join(name);
                fs::create_dir_all(file.parent().unwrap()).unwrap();
                fs::write(file, text).unwrap();
            }
            run_git(&path, &["add", "."]);
            run_git(
                &path,
                &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first"],
            );
            Member {
                folder: folder.to_owned(),
                path,
            }
        }
    }

    impl Drop for Session {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    const IGNORE: (&str, &str) = (".gitignore", "node_modules/\n.venv/\n__pycache__/\n");

    fn core(s: &Session) -> Member {
        s.repo(
            "libs/core",
            &[
                IGNORE,
                ("package.json", r#"{ "name": "@acme/core", "version": "1.2.0" }"#),
            ],
        )
    }

    fn api(s: &Session, files: &[(&str, &str)]) -> Member {
        let mut all = vec![
            IGNORE,
            (
                "package.json",
                r#"{ "name": "api", "dependencies": { "@acme/core": "^1.2.0", "express": "^4" } }"#,
            ),
        ];
        all.extend_from_slice(files);
        s.repo("api", &all)
    }

    #[test]
    fn finds_which_member_uses_which() {
        let s = Session::new();
        let core = core(&s);
        let api = api(&s, &[]);
        let web = s.repo(
            "web",
            &[
                IGNORE,
                (
                    "package.json",
                    r#"{ "name": "web", "private": true, "workspaces": ["apps/*"] }"#,
                ),
                (
                    "apps/site/package.json",
                    r#"{ "name": "site", "devDependencies": { "@acme/core": "workspace:*", "api": "^2" } }"#,
                ),
            ],
        );
        let pairs = detect(&[core, api, web]);
        let seen: Vec<(&str, &str, &str)> = pairs
            .iter()
            .map(|p| (p.package.as_str(), p.library.as_str(), p.consumer.as_str()))
            .collect();
        // `workspace:` is local already; `api` is used by web's site package.
        assert_eq!(
            seen,
            [("@acme/core", "libs/core", "api"), ("api", "api", "web/apps/site")]
        );
        assert_eq!(pairs[1].consumer_dir, s.dir.join("web/apps/site"));
    }

    #[test]
    fn finds_python_libraries_by_their_normalized_name() {
        let s = Session::new();
        let core = s.repo(
            "core",
            &[
                IGNORE,
                ("pyproject.toml", "[project]\nname = \"Acme_Core\"\nversion = \"1.0\"\n"),
            ],
        );
        let svc = s.repo(
            "svc",
            &[
                IGNORE,
                (
                    "pyproject.toml",
                    "[project]\nname = \"svc\"\ndependencies = [\"acme-core[fast]>=1.0; python_version > '3.8'\"]\n",
                ),
            ],
        );
        let poetry = s.repo(
            "old",
            &[
                IGNORE,
                (
                    "pyproject.toml",
                    "[tool.poetry]\nname = \"old\"\n[tool.poetry.dependencies]\npython = \"^3.11\"\n\
                     acme-core = { path = \"../core\" }\n[tool.poetry.group.dev.dependencies]\nsvc = \"^1\"\n",
                ),
            ],
        );
        let pairs = detect(&[core, svc, poetry]);
        let seen: Vec<(&str, &str)> = pairs
            .iter()
            .map(|p| (p.package.as_str(), p.consumer.as_str()))
            .collect();
        // Poetry's path dependency points at a folder already.
        assert_eq!(seen, [("acme-core", "svc"), ("svc", "old")]);
        assert_eq!(normalize("Acme__Core.utils"), "acme-core-utils");
        // A folder already gone still compares through the links above it (`/tmp` is `/private/tmp` on macOS).
        let tmp = std::env::temp_dir().join("ava-links-gone/core");
        assert!(same(
            &tmp,
            &fs::canonicalize(std::env::temp_dir())
                .unwrap()
                .join("ava-links-gone/core")
        ));
        assert!(!same(&tmp, &std::env::temp_dir().join("ava-links-gone/other")));
        assert_eq!(requirement("core @ file:///x/core"), None);
    }

    #[test]
    fn links_into_node_modules_and_puts_the_own_copy_back() {
        let s = Session::new();
        let core = core(&s);
        let api = api(&s, &[("pnpm-lock.yaml", "lockfileVersion: '9.0'\n")]);
        let members = [core.clone(), api.clone()];

        // Not installed yet: nothing to link into.
        let views = reconcile(&s.dir, "shared-auth", &members);
        assert_eq!(views.len(), 1);
        assert_eq!(views[0].state, LinkState::Pending);
        assert_eq!(views[0].manager, "pnpm");
        assert!(views[0].by_hand.as_deref().unwrap().contains("pnpm install"));

        // Installed: pnpm's own entry is put aside and the library linked in its place.
        let own = api.path.join("node_modules/@acme/core");
        fs::create_dir_all(&own).unwrap();
        fs::write(own.join("index.js"), "registry").unwrap();
        let views = reconcile(&s.dir, "shared-auth", &members);
        assert_eq!(views[0].state, LinkState::Linked, "{views:?}");
        assert_eq!(fs::read_link(&own).unwrap(), core.path);
        // Git sees nothing in either repository.
        assert_eq!(git(&api.path, &["status", "--porcelain"]).unwrap(), "");
        assert_eq!(git(&core.path, &["status", "--porcelain"]).unwrap(), "");
        // The agent is told.
        let note = fs::read_to_string(s.dir.join(NOTE)).unwrap();
        assert!(
            note.contains("`@acme/core` from libs/core in api: linked (pnpm)."),
            "{note}"
        );
        assert_eq!(fs::read_to_string(s.dir.join(CLAUDE_NOTE)).unwrap(), CLAUDE_IMPORT);

        // A reinstall replaced it: linked again.
        fs::remove_file(&own).unwrap();
        fs::create_dir_all(&own).unwrap();
        fs::write(own.join("index.js"), "reinstalled").unwrap();
        assert_eq!(reconcile(&s.dir, "shared-auth", &members)[0].state, LinkState::Linked);
        // Linking again (a second listing at the same time) never puts AVA's own link aside as the consumer's copy.
        link_node(&own, &core.path, "@acme/core").unwrap();
        assert_eq!(fs::read_link(&own).unwrap(), core.path);

        // The library goes: the consumer's own copy comes back.
        undo(&detect(&members));
        assert!(!fs::symlink_metadata(&own).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_to_string(own.join("index.js")).unwrap(), "reinstalled");

        // Nothing left to link: the note goes.
        reconcile(&s.dir, "shared-auth", &[api]);
        assert!(!s.dir.join(NOTE).exists() && !s.dir.join(CLAUDE_NOTE).exists());
    }

    #[test]
    fn never_links_where_git_would_see_it() {
        let s = Session::new();
        let core = core(&s);
        let api = s.repo(
            "api",
            &[(
                "package.json",
                r#"{ "name": "api", "dependencies": { "@acme/core": "^1.2.0" } }"#,
            )],
        );
        fs::create_dir_all(api.path.join("node_modules")).unwrap();
        let views = reconcile(&s.dir, "b", &[core, api.clone()]);
        assert_eq!(views[0].state, LinkState::NotLinked);
        assert!(views[0].reason.as_deref().unwrap().contains("not ignored by git"));
        assert!(!api.path.join("node_modules/@acme").exists());
    }

    #[test]
    fn says_why_yarn_plug_n_play_is_not_linked() {
        let s = Session::new();
        let core = core(&s);
        let api = api(&s, &[("yarn.lock", ""), (".yarnrc.yml", "enableTelemetry: false\n")]);
        let views = reconcile(&s.dir, "b", &[core, api]);
        assert_eq!(views[0].state, LinkState::NotLinked);
        assert_eq!(views[0].manager, "Yarn Plug'n'Play");
        assert!(views[0].by_hand.as_deref().unwrap().contains("yarn link"));
        let note = fs::read_to_string(s.dir.join(NOTE)).unwrap();
        assert!(note.contains("not linked. ") && note.contains("yarn unlink"), "{note}");
        // A node_modules linker is linked as usual.
        assert_eq!(node_manager(&s.dir.join("libs/core")), ("npm", true));
    }

    #[test]
    fn reads_a_python_environment() {
        let s = Session::new();
        let core = s.repo(
            "core",
            &[IGNORE, ("pyproject.toml", "[project]\nname = \"acme-core\"\n")],
        );
        let svc = s.repo(
            "svc",
            &[
                IGNORE,
                (
                    "pyproject.toml",
                    "[project]\nname = \"svc\"\ndependencies = [\"acme-core\"]\n",
                ),
            ],
        );
        let members = [core.clone(), svc.clone()];
        // No environment yet.
        let views = reconcile_with(&s.dir, "b", &members, false);
        assert_eq!(views[0].state, LinkState::Pending);
        assert!(views[0].reason.as_deref().unwrap().contains("no .venv"));

        // The registry's version installed: AVA would install the library over it.
        let venv = svc.path.join(".venv");
        let site = venv.join("lib/python3.12/site-packages");
        fs::create_dir_all(site.join("acme_core-1.4.0.dist-info")).unwrap();
        fs::write(venv.join("pyvenv.cfg"), "home = /usr/bin\n").unwrap();
        let found = installed(&venv, "acme-core").unwrap();
        assert_eq!((found.version.as_str(), found.editable_at), ("1.4.0", None));

        // The library's folder installed in editable mode: linked.
        fs::remove_dir_all(site.join("acme_core-1.4.0.dist-info")).unwrap();
        let info = site.join("acme_core-0.0.0.dist-info");
        fs::create_dir_all(&info).unwrap();
        let url = format!("file://{}", core.path.to_string_lossy().replace(' ', "%20"));
        fs::write(
            info.join("direct_url.json"),
            serde_json::json!({ "url": url, "dir_info": { "editable": true } }).to_string(),
        )
        .unwrap();
        let views = reconcile_with(&s.dir, "b", &members, false);
        assert_eq!(views[0].state, LinkState::Linked, "{views:?}");
        assert_eq!(git(&svc.path, &["status", "--porcelain"]).unwrap(), "");

        // Installing again over AVA's own editable install keeps the registry's version to put back.
        let pair = &detect(&members)[0];
        let tool = Installer {
            manager: "pip",
            program: PathBuf::from("true"),
            install: Vec::new(),
            uninstall: Vec::new(),
        };
        write_record(
            &venv,
            &BTreeMap::from([("acme-core".to_owned(), Some("1.4.0".to_owned()))]),
        );
        let ours = installed(&venv, "acme-core");
        install_editable(pair, &venv, &tool, ours.as_ref()).unwrap();
        assert_eq!(read_record(&venv)["acme-core"].as_deref(), Some("1.4.0"));
        let registry = Installed {
            dist_info: info.clone(),
            version: "1.5.0".into(),
            editable_at: None,
        };
        install_editable(pair, &venv, &tool, Some(&registry)).unwrap();
        assert_eq!(read_record(&venv)["acme-core"].as_deref(), Some("1.5.0"));
    }

    /// End to end with the real tools: `cargo test -- --ignored links_for_real` with pnpm and uv installed.
    #[test]
    #[ignore = "needs pnpm, uv and the network"]
    fn links_for_real() {
        let s = Session::new();
        let core = s.repo(
            "libs/core",
            &[
                IGNORE,
                (
                    "package.json",
                    r#"{ "name": "@acme/core", "version": "1.0.0", "main": "index.js" }"#,
                ),
                ("index.js", "module.exports = 'from the session';\n"),
                (
                    "pyproject.toml",
                    "[project]\nname = \"acme-core\"\nversion = \"0.1.0\"\n[build-system]\n\
                     requires = [\"hatchling\"]\nbuild-backend = \"hatchling.build\"\n",
                ),
                ("src/acme_core/__init__.py", "WHERE = 'session'\n"),
            ],
        );
        let api = s.repo(
            "api",
            &[
                IGNORE,
                (
                    "package.json",
                    r#"{ "name": "api", "dependencies": { "@acme/core": "^1.0.0" } }"#,
                ),
                (
                    "pyproject.toml",
                    "[project]\nname = \"api\"\nversion = \"0.1.0\"\nrequires-python = \">=3.9\"\n\
                     dependencies = [\"acme-core\"]\n",
                ),
            ],
        );
        // The registry's copy, as an install leaves it.
        fs::create_dir_all(api.path.join("node_modules/@acme/core")).unwrap();
        fs::write(
            api.path.join("node_modules/@acme/core/index.js"),
            "module.exports = 'from the registry';\n",
        )
        .unwrap();
        assert!(
            std::process::Command::new("uv")
                .args(["venv", "--quiet"])
                .current_dir(&api.path)
                .status()
                .unwrap()
                .success()
        );
        let members = [core, api.clone()];
        let first = reconcile(&s.dir, "b", &members);
        assert!(
            first
                .iter()
                .any(|v| v.kind == LinkKind::Node && v.state == LinkState::Linked)
        );
        for _ in 0..120 {
            if reconcile(&s.dir, "b", &members)
                .iter()
                .all(|v| v.state == LinkState::Linked)
            {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        let views = reconcile(&s.dir, "b", &members);
        assert!(views.iter().all(|v| v.state == LinkState::Linked), "{views:?}");
        let node = std::process::Command::new("node")
            .args(["-p", "require('@acme/core')"])
            .current_dir(&api.path)
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&node.stdout).trim(), "from the session");
        let python = std::process::Command::new(api.path.join(".venv/bin/python"))
            .args(["-c", "import acme_core; print(acme_core.WHERE)"])
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&python.stdout).trim(), "session");
        assert_eq!(git(&api.path, &["status", "--porcelain"]).unwrap(), "");
        assert_eq!(git(&s.dir.join("libs/core"), &["status", "--porcelain"]).unwrap(), "");
        undo(&detect(&members));
        let python = std::process::Command::new(api.path.join(".venv/bin/python"))
            .args(["-c", "import acme_core"])
            .output()
            .unwrap();
        assert!(!python.status.success(), "the editable install is gone");
    }
}
