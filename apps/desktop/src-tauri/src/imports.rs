//! Imports that follow a moved or renamed file, as VS Code's `js/ts.updateImportsOnFileMove`: once the explorer moved
//! files on disk, the JavaScript and TypeScript sources that import them (and the moved files' own relative imports)
//! get their specifiers rewritten. Relative specifiers and tsconfig `paths` aliases (`@/*`) are handled.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

const SOURCES: &[&str] = &[
    "ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts", "vue", "svelte", "astro",
];
/// What a specifier may leave out, tried in this order, as TypeScript resolves modules.
const SUFFIXES: &[&str] = &[
    ".ts",
    ".tsx",
    ".d.ts",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".mts",
    ".cts",
    ".vue",
    ".svelte",
    "/index.ts",
    "/index.tsx",
    "/index.js",
    "/index.jsx",
];
/// ESM TypeScript writes `./a.js` for `a.ts`.
const JS_FOR_TS: &[(&str, &[&str])] = &[
    (".js", &[".ts", ".tsx"]),
    (".jsx", &[".tsx"]),
    (".mjs", &[".mts"]),
    (".cjs", &[".cts"]),
];

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct ImportUpdate {
    /// The file whose imports change, from the project folder.
    path: String,
    /// How many of its imports change.
    count: usize,
}

/// The imports that the moves (`[from, to]`, already done on disk) change; written when `apply`, only counted
/// otherwise (to ask first).
#[tauri::command]
pub async fn update_imports(
    store: State<'_, Store>,
    project_id: String,
    moves: Vec<(String, String)>,
    apply: bool,
) -> Result<Vec<ImportUpdate>> {
    let root = crate::files::root(&store, &project_id)?;
    crate::github::blocking(move || Ok(update(&root, &moves, apply))).await
}

pub(crate) fn update(root: &Path, moves: &[(String, String)], apply: bool) -> Vec<ImportUpdate> {
    let moves: Vec<(String, String)> = moves
        .iter()
        .map(|(a, b)| (clean(a), clean(b)))
        .filter(|(a, b)| a != b)
        .collect();
    if moves.is_empty() {
        return vec![];
    }
    let mut aliases = Aliases::default();
    let mut out = vec![];
    for path in sources(root) {
        let Ok(text) = fs::read_to_string(root.join(&path)) else {
            continue;
        };
        let old = old_path(&path, &moves);
        let (new_text, count) = rewrite(&text, |spec| {
            let alias = aliases.of(root, &path);
            respecify(spec, &old, &path, &moves, alias)
        });
        if count == 0 {
            continue;
        }
        if apply && fs::write(root.join(&path), new_text).is_err() {
            continue;
        }
        out.push(ImportUpdate { path, count });
    }
    out
}

/// A path relative to the project, with `/` and without `./` or a trailing `/`.
fn clean(path: &str) -> String {
    normalize(&path.replace('\\', "/")).unwrap_or_default()
}

/// Resolves `.` and `..`; `None` above the project.
fn normalize(path: &str) -> Option<String> {
    let mut parts: Vec<&str> = vec![];
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}

fn join(dir: &str, rest: &str) -> Option<String> {
    normalize(&if dir.is_empty() {
        rest.to_owned()
    } else {
        format!("{dir}/{rest}")
    })
}

/// The project's source files: git's tracked and untracked ones, outside what it ignores; a walk without git.
fn sources(root: &Path) -> Vec<String> {
    let is_source = |p: &str| p.rsplit_once('.').is_some_and(|(_, ext)| SOURCES.contains(&ext));
    let git = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["ls-files", "-co", "--exclude-standard", "-z"])
        .output();
    if let Ok(out) = git
        && out.status.success()
    {
        return String::from_utf8_lossy(&out.stdout)
            .split('\0')
            .filter(|p| !p.is_empty() && is_source(p) && root.join(p).is_file())
            .map(str::to_owned)
            .collect();
    }
    let mut found = vec![];
    let mut stack = vec![PathBuf::new()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(root.join(&dir)) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if matches!(name.as_str(), "node_modules" | ".git" | "target" | "dist" | "build") {
                continue;
            }
            let rel = dir.join(&name);
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                stack.push(rel);
            } else if is_source(&name) {
                found.push(rel.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    found
}

/// Where a file was before the moves.
fn old_path(path: &str, moves: &[(String, String)]) -> String {
    for (from, to) in moves {
        if path == to {
            return from.clone();
        }
        if let Some(rest) = path.strip_prefix(&format!("{to}/")) {
            return format!("{from}/{rest}");
        }
    }
    path.to_owned()
}

/// Where what `base` (a path as a specifier names it, maybe without its extension) pointed to is now.
fn moved_target(base: &str, moves: &[(String, String)]) -> Option<String> {
    for (from, to) in moves {
        if base == from {
            return Some(to.clone());
        }
        if let Some(rest) = base.strip_prefix(&format!("{from}/")) {
            return Some(format!("{to}/{rest}"));
        }
        // `./a` for `a.ts`, `./dir` for `dir/index.ts`.
        for suffix in SUFFIXES {
            if format!("{base}{suffix}") == *from {
                return Some(if suffix.starts_with("/index.") {
                    let name = to.rsplit('/').next().unwrap_or("");
                    if name.starts_with("index.") {
                        parent(to).to_owned()
                    } else {
                        without_extension(to)
                    }
                } else {
                    without_extension(to)
                });
            }
        }
        for (js, ts) in JS_FOR_TS {
            if let Some(stem) = base.strip_suffix(js)
                && ts.iter().any(|ext| format!("{stem}{ext}") == *from)
            {
                return Some(format!("{}{js}", without_extension(to)));
            }
        }
    }
    None
}

fn without_extension(path: &str) -> String {
    let (dir, name) = path.rsplit_once('/').map_or(("", path), |(d, n)| (d, n));
    let stem = name
        .strip_suffix(".d.ts")
        .unwrap_or_else(|| name.rsplit_once('.').map_or(name, |(s, _)| s));
    if dir.is_empty() {
        stem.to_owned()
    } else {
        format!("{dir}/{stem}")
    }
}

/// `to` written from `from_dir`: `./x`, `../x`.
fn relative(from_dir: &str, to: &str) -> String {
    let a: Vec<&str> = from_dir.split('/').filter(|s| !s.is_empty()).collect();
    let b: Vec<&str> = to.split('/').filter(|s| !s.is_empty()).collect();
    let common = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let mut parts: Vec<&str> = vec![".."; a.len() - common];
    parts.extend(&b[common..]);
    let joined = parts.join("/");
    if joined.starts_with("..") {
        joined
    } else if joined.is_empty() {
        ".".into()
    } else {
        format!("./{joined}")
    }
}

/// The new specifier for `spec`, written in `path` (once at `old`), when the moves change it.
fn respecify(spec: &str, old: &str, path: &str, moves: &[(String, String)], aliases: &[Alias]) -> Option<String> {
    let alias = aliases.iter().find(|a| spec.starts_with(&a.prefix));
    let base = match alias {
        Some(a) => join(&a.dir, &spec[a.prefix.len()..])?,
        None if spec == "." || spec == ".." || spec.starts_with("./") || spec.starts_with("../") => {
            join(parent(old), spec)?
        }
        None => return None,
    };
    let target = moved_target(&base, moves).unwrap_or(base);
    let new = match alias {
        Some(a) => match target.strip_prefix(&format!("{}/", a.dir)) {
            Some(rest) => format!("{}{rest}", a.prefix),
            None => relative(parent(path), &target),
        },
        None => relative(parent(path), &target),
    };
    (new != spec).then_some(new)
}

/// Rewrites the module specifiers of `text` (after `from`, `import`, `import(`, `require(`, `export … from`) that
/// `change` gives a new value; returns the text and how many changed. Strings elsewhere and comments are left.
fn rewrite(text: &str, mut change: impl FnMut(&str) -> Option<String>) -> (String, usize) {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut count = 0;
    let mut last = 0;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'/' if bytes.get(i + 1) == Some(&b'/') => {
                i = text[i..].find('\n').map_or(bytes.len(), |n| i + n);
            }
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                i = text[i + 2..].find("*/").map_or(bytes.len(), |n| i + 2 + n + 2);
            }
            quote @ (b'\'' | b'"' | b'`') => {
                let Some(len) = text[i + 1..].find([quote as char, '\n']) else {
                    break;
                };
                let end = i + 1 + len;
                if bytes[end] != quote {
                    i += 1;
                    continue;
                }
                if quote != b'`'
                    && is_specifier(&text[..i])
                    && let Some(new) = change(&text[i + 1..end])
                {
                    out.push_str(&text[last..=i]);
                    out.push_str(&new);
                    last = end;
                    count += 1;
                }
                i = end + 1;
            }
            _ => i += 1,
        }
    }
    out.push_str(&text[last..]);
    (out, count)
}

/// Whether a string after this text is a module specifier.
fn is_specifier(before: &str) -> bool {
    let before = before.trim_end();
    let word = |text: &str, w: &str| {
        text.strip_suffix(w)
            .is_some_and(|rest| !rest.ends_with(|c: char| c.is_alphanumeric() || c == '_' || c == '$' || c == '.'))
    };
    if word(before, "from") || word(before, "import") {
        return true;
    }
    before.strip_suffix('(').is_some_and(|rest| {
        let rest = rest.trim_end();
        word(rest, "import") || word(rest, "require")
    })
}

/// A tsconfig `paths` entry with one wildcard: `@/*` → `src/*`, as `@/` and the folder from the project.
#[derive(Debug, Clone)]
struct Alias {
    prefix: String,
    dir: String,
}

/// The aliases of each folder's nearest tsconfig.json, read once.
#[derive(Default)]
struct Aliases(HashMap<String, Vec<Alias>>);

impl Aliases {
    fn of(&mut self, root: &Path, file: &str) -> &[Alias] {
        let mut dir = parent(file).to_owned();
        let config = loop {
            if root.join(&dir).join("tsconfig.json").is_file() {
                break Some(dir.clone());
            }
            if dir.is_empty() {
                break None;
            }
            dir = parent(&dir).to_owned();
        };
        let Some(config) = config else { return &[] };
        self.0
            .entry(config.clone())
            .or_insert_with(|| read_aliases(root, &config))
    }
}

fn read_aliases(root: &Path, dir: &str) -> Vec<Alias> {
    let Ok(text) = fs::read_to_string(root.join(dir).join("tsconfig.json")) else {
        return vec![];
    };
    let Ok(config) = serde_json::from_str::<Value>(&crate::user_settings::strip_jsonc(&text)) else {
        return vec![];
    };
    let options = &config["compilerOptions"];
    let base = options["baseUrl"]
        .as_str()
        .and_then(|b| join(dir, b))
        .unwrap_or_else(|| dir.to_owned());
    let Some(paths) = options["paths"].as_object() else {
        return vec![];
    };
    paths
        .iter()
        .filter_map(|(key, targets)| {
            let prefix = key.strip_suffix('*')?;
            let target = targets.as_array()?.first()?.as_str()?.strip_suffix('*')?;
            let dir = join(&base, target.trim_end_matches('/'))?;
            (!prefix.is_empty()).then(|| Alias {
                prefix: prefix.to_owned(),
                dir,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn moves(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter().map(|(a, b)| ((*a).to_owned(), (*b).to_owned())).collect()
    }

    #[test]
    fn finds_specifiers_and_leaves_other_strings() {
        let text = "import a from './a';\nimport './side';\nexport * from \"./b\";\nconst c = await import('./c');\n\
                    const d = require( './d' );\nconst e = './e';\n// import x from './f'\nlog(`./g`);\n";
        let mut seen = vec![];
        let (_, count) = rewrite(text, |s| {
            seen.push(s.to_owned());
            None
        });
        assert_eq!(count, 0);
        assert_eq!(seen, ["./a", "./side", "./b", "./c", "./d"]);
    }

    #[test]
    fn follows_files_folders_and_the_moved_files_own_imports() {
        let m = moves(&[("src/lib/a.ts", "src/util/b.ts")]);
        let fix = |spec: &str, file: &str| respecify(spec, &old_path(file, &m), file, &m, &[]);
        assert_eq!(fix("./lib/a", "src/main.ts").as_deref(), Some("./util/b"));
        assert_eq!(fix("../lib/a.js", "src/x/y.ts").as_deref(), Some("../util/b.js"));
        assert_eq!(fix("./lib/other", "src/main.ts"), None);
        // The moved file's own imports, from its new folder.
        assert_eq!(fix("./c", "src/util/b.ts").as_deref(), Some("../lib/c"));
        let m = moves(&[("src/components", "src/ui")]);
        let fix = |spec: &str, file: &str| respecify(spec, &old_path(file, &m), file, &m, &[]);
        assert_eq!(fix("./components", "src/main.ts").as_deref(), Some("./ui"));
        assert_eq!(
            fix("./components/Button", "src/main.ts").as_deref(),
            Some("./ui/Button")
        );
        assert_eq!(fix("./Card", "src/ui/Button.tsx"), None);
        assert_eq!(fix("../main", "src/ui/Button.tsx"), None);
    }

    #[test]
    fn keeps_aliases() {
        let alias = [Alias {
            prefix: "@/".into(),
            dir: "apps/web/src".into(),
        }];
        let m = moves(&[("apps/web/src/lib/a.ts", "apps/web/src/core/a.ts")]);
        let fix = |spec: &str, file: &str| respecify(spec, &old_path(file, &m), file, &m, &alias);
        assert_eq!(fix("@/lib/a", "apps/web/src/main.tsx").as_deref(), Some("@/core/a"));
        assert_eq!(fix("@/lib/b", "apps/web/src/main.tsx"), None);
    }

    #[test]
    fn updates_a_project_on_disk() {
        let dir = std::env::temp_dir().join(format!("ava-imports-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("src/lib")).unwrap();
        fs::write(
            dir.join("tsconfig.json"),
            r#"{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }"#,
        )
        .unwrap();
        fs::write(
            dir.join("src/main.ts"),
            "import { a } from './lib/a';\nimport { b } from '@/lib/a';\n",
        )
        .unwrap();
        fs::write(dir.join("src/lib/a.ts"), "export * from '../main';\n").unwrap();
        fs::create_dir_all(dir.join("src/core")).unwrap();
        fs::rename(dir.join("src/lib/a.ts"), dir.join("src/core/a.ts")).unwrap();
        let m = moves(&[("src/lib/a.ts", "src/core/a.ts")]);
        assert_eq!(
            update(&dir, &m, false),
            [ImportUpdate {
                path: "src/main.ts".into(),
                count: 2
            }]
        );
        update(&dir, &m, true);
        assert_eq!(
            fs::read_to_string(dir.join("src/main.ts")).unwrap(),
            "import { a } from './core/a';\nimport { b } from '@/core/a';\n"
        );
        assert_eq!(
            fs::read_to_string(dir.join("src/core/a.ts")).unwrap(),
            "export * from '../main';\n"
        );
        fs::remove_dir_all(&dir).unwrap();
    }
}
