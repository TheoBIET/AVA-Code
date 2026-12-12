//! The repository's own theme as design tokens: CSS variables read from the project's stylesheets (shadcn `:root` and
//! `.dark`, Tailwind 4 `@theme`), and the map from a token to the Tailwind colour class that uses it.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path};

use serde::Serialize;

use super::change::Mode;

/// How deep auto-detection walks below the root.
const MAX_DEPTH: usize = 6;
/// How many `.css` files auto-detection visits before it stops.
const MAX_CSS_FILES: usize = 400;
/// Directories auto-detection never enters (hidden directories are skipped too).
const SKIPPED_DIRS: &[&str] = &["node_modules", "dist", "build", "target", ".next"];
/// How many `var()` hops `resolve` follows before it gives up.
const MAX_HOPS: usize = 16;

type Vars = BTreeMap<String, String>;

/// What the repository's CSS offers: the two sets of variables, where they came from, and the Tailwind classes.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoTokens {
    /// Variables of the light theme, named without the leading `--`.
    pub light: Vars,
    /// Variables of the dark theme.
    pub dark: Vars,
    /// The CSS files read, relative to the root, with `/` separators.
    pub files: Vec<String>,
    /// Token name to Tailwind colour suffix (`primary` for `bg-primary`).
    pub classes: BTreeMap<String, String>,
}

/// Reads the repository's tokens from `theme_files` (relative to `root`), or from the CSS files auto-detection finds
/// when the list is empty. Later files override earlier ones, in sorted path order.
pub fn read_repo_tokens(root: &Path, theme_files: &[String]) -> RepoTokens {
    let mut files: Vec<String> = if theme_files.is_empty() {
        detect_files(root)
    } else {
        theme_files.iter().map(|f| f.replace('\\', "/")).collect()
    };
    files.sort();
    files.dedup();
    let mut out = RepoTokens::default();
    let canonical_root = root.canonicalize().ok();
    for file in files {
        if !stays_inside(root, canonical_root.as_deref(), &file) {
            continue;
        }
        let Ok(css) = fs::read_to_string(root.join(&file)) else {
            continue;
        };
        let (light, dark) = parse_css_vars(&css);
        out.light.extend(light);
        out.dark.extend(dark);
        out.files.push(file);
    }
    out.classes = tailwind_classes(&out.light, &out.dark);
    out
}

/// Whether `file` is a path below `root`: relative, without `..`, and (symlinks followed) still inside the root. The
/// design file is writable by agents, so its `theme_files` are not trusted.
fn stays_inside(root: &Path, canonical_root: Option<&Path>, file: &str) -> bool {
    let relative = Path::new(file);
    if !relative
        .components()
        .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
    {
        return false;
    }
    match (canonical_root, root.join(relative).canonicalize()) {
        (Some(base), Ok(path)) => path.starts_with(base),
        _ => false,
    }
}

/// The CSS files below `root` that hold a theme (`:root`, `@theme` or `.dark`), as relative paths.
fn detect_files(root: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut visited = 0;
    walk(root, root, 0, &mut visited, &mut found);
    found
}

fn walk(root: &Path, dir: &Path, depth: usize, visited: &mut usize, found: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        if *visited >= MAX_CSS_FILES {
            return;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            if depth < MAX_DEPTH && !name.starts_with('.') && !SKIPPED_DIRS.contains(&name.as_str()) {
                walk(root, &path, depth + 1, visited, found);
            }
        } else if kind.is_file() && name.ends_with(".css") {
            *visited += 1;
            let Ok(css) = fs::read_to_string(&path) else {
                continue;
            };
            if (css.contains(":root") || css.contains("@theme") || css.contains(".dark"))
                && let Ok(rel) = path.strip_prefix(root)
            {
                found.push(rel.to_string_lossy().replace('\\', "/"));
            }
        }
    }
}

/// What a `{` opened.
enum Block {
    /// A rule whose variables belong to a theme, or to none (`None`).
    Rule(Option<Mode>),
    /// An at-rule that only wraps others (`@media`, `@layer`…); `dark` when it is a dark colour scheme query.
    Wrapper { dark: bool },
}

/// Removes `/* … */` comments.
fn strip_comments(css: &str) -> String {
    let mut out = String::with_capacity(css.len());
    let mut rest = css;
    while let Some(start) = rest.find("/*") {
        out.push_str(&rest[..start]);
        rest = match rest[start + 2..].find("*/") {
            Some(end) => &rest[start + 2 + end + 2..],
            None => "",
        };
    }
    out.push_str(rest);
    out
}

/// Whether `selector` holds `.dark` as a whole class name.
fn has_dark_class(selector: &str) -> bool {
    selector.match_indices(".dark").any(|(i, m)| {
        !selector[i + m.len()..]
            .chars()
            .next()
            .is_some_and(|c| c.is_alphanumeric() || c == '-' || c == '_')
    })
}

/// Whether `selector` is exactly a dark theme switch: `.dark`, `:root.dark`, `html.dark`, `.dark:root` or a
/// `data-theme` dark attribute, optionally on `:root` / `html`. Descendant selectors (`.dark .card`) are not.
fn is_dark_selector(selector: &str) -> bool {
    let rest = selector
        .strip_prefix(":root")
        .or_else(|| selector.strip_prefix("html"))
        .unwrap_or(selector);
    matches!(
        rest,
        ".dark" | ".dark:root" | "[data-theme=\"dark\"]" | "[data-theme='dark']" | "[data-theme=dark]"
    ) || selector == ".dark:root"
}

/// The theme a rule's selector list names, if any.
fn selector_mode(prelude: &str, in_dark_media: bool) -> Option<Mode> {
    let mut mode = None;
    for selector in prelude.split(',').map(str::trim) {
        if is_dark_selector(selector) {
            return Some(Mode::Dark);
        }
        if selector == ":root" || selector == "html" || selector.starts_with("@theme") {
            mode = Some(if in_dark_media { Mode::Dark } else { Mode::Light });
        }
    }
    mode
}

/// Whether an at-rule prelude is a dark colour scheme media query.
fn is_dark_media(prelude: &str) -> bool {
    let squeezed: String = prelude.chars().filter(|c| !c.is_whitespace()).collect();
    squeezed.starts_with("@media") && squeezed.contains("prefers-color-scheme:dark")
}

/// Reads the custom properties of a stylesheet: `(light, dark)`, names without `--`. `:root` and `@theme` give the
/// light set, `.dark`, `[data-theme="dark"]` and `:root` inside a dark `prefers-color-scheme` query the dark one.
pub fn parse_css_vars(css: &str) -> (Vars, Vars) {
    let css = strip_comments(css);
    let (mut light, mut dark) = (Vars::new(), Vars::new());
    let mut stack: Vec<Block> = Vec::new();
    let mut buf = String::new();
    let mut parens = 0usize;
    // The quote of the string being read, and whether the last character was a backslash inside it.
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for c in css.chars() {
        if let Some(q) = quote {
            buf.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == q {
                quote = None;
            }
            continue;
        }
        match c {
            '"' | '\'' => {
                quote = Some(c);
                buf.push(c);
            }
            '(' => {
                parens += 1;
                buf.push(c);
            }
            ')' => {
                parens = parens.saturating_sub(1);
                buf.push(c);
            }
            '{' if parens == 0 => {
                let prelude = buf.trim().to_string();
                buf.clear();
                let in_dark_media = stack.iter().any(|b| matches!(b, Block::Wrapper { dark: true }));
                if prelude.starts_with('@') && !prelude.starts_with("@theme") {
                    stack.push(Block::Wrapper {
                        dark: is_dark_media(&prelude),
                    });
                } else {
                    stack.push(Block::Rule(selector_mode(&prelude, in_dark_media)));
                }
            }
            '}' if parens == 0 => {
                declare(&buf, stack.last(), &mut light, &mut dark);
                buf.clear();
                stack.pop();
            }
            ';' if parens == 0 => {
                declare(&buf, stack.last(), &mut light, &mut dark);
                buf.clear();
            }
            _ => buf.push(c),
        }
    }
    (light, dark)
}

/// Records `--name: value` into the set of the innermost block, when that block is a theme.
fn declare(decl: &str, block: Option<&Block>, light: &mut Vars, dark: &mut Vars) {
    let Some(Block::Rule(Some(mode))) = block else {
        return;
    };
    let Some((name, value)) = decl.split_once(':') else {
        return;
    };
    let Some(name) = name.trim().strip_prefix("--") else {
        return;
    };
    let value = value.trim();
    let value = value.strip_suffix("!important").map_or(value, |v| v.trim_end());
    if name.is_empty() || value.is_empty() {
        return;
    }
    let target = if *mode == Mode::Dark { dark } else { light };
    target.insert(name.to_string(), value.to_string());
}

/// The variable `name` in `mode`; the dark theme falls back to the light one, as the cascade does.
fn lookup<'a>(name: &str, light: &'a Vars, dark: &'a Vars, mode: Mode) -> Option<&'a String> {
    let from_dark = if mode == Mode::Dark { dark.get(name) } else { None };
    from_dark.or_else(|| light.get(name))
}

/// The final literal value of the variable `name` in `mode` (no `var(` left in it), following `var(--x)` and
/// `var(--x, fallback)` through both sets. `None` on a loop, a miss without a fallback, or more than 16 hops.
pub fn resolve(name: &str, light: &Vars, dark: &Vars, mode: Mode) -> Option<String> {
    let name = name.trim().trim_start_matches("--");
    let value = lookup(name, light, dark, mode)?;
    expand(value, light, dark, mode, 1)
}

/// Replaces every `var(…)` in `value` by what it resolves to.
fn expand(value: &str, light: &Vars, dark: &Vars, mode: Mode, hops: usize) -> Option<String> {
    if hops > MAX_HOPS {
        return None;
    }
    let mut out = String::new();
    let mut rest = value;
    while let Some(start) = rest.find("var(") {
        out.push_str(&rest[..start]);
        let args_start = start + 4;
        let mut depth = 1;
        let mut end = None;
        for (i, c) in rest[args_start..].char_indices() {
            match c {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        end = Some(args_start + i);
                        break;
                    }
                }
                _ => {}
            }
        }
        let end = end?;
        let args = &rest[args_start..end];
        let (var, fallback) = split_top_level_comma(args);
        let var = var.trim().trim_start_matches("--");
        let resolved = match lookup(var, light, dark, mode) {
            Some(v) => expand(v, light, dark, mode, hops + 1)?,
            None => expand(fallback?.trim(), light, dark, mode, hops + 1)?,
        };
        out.push_str(&resolved);
        rest = &rest[end + 1..];
    }
    out.push_str(rest);
    Some(out.trim().to_string())
}

/// Splits `a, b, c` at its first comma outside parentheses.
fn split_top_level_comma(args: &str) -> (&str, Option<&str>) {
    let mut depth = 0;
    for (i, c) in args.char_indices() {
        match c {
            '(' => depth += 1,
            ')' => depth -= 1,
            ',' if depth == 0 => return (&args[..i], Some(&args[i + 1..])),
            _ => {}
        }
    }
    (args, None)
}

/// A token `T` maps to the suffix `S` when a token `color-S` is `var(--T)` (shadcn with `@theme inline`), or when `T`
/// is `color-S` itself.
fn tailwind_classes(light: &Vars, dark: &Vars) -> BTreeMap<String, String> {
    let mut classes = BTreeMap::new();
    for (name, value) in light.iter().chain(dark.iter()) {
        let Some(suffix) = name.strip_prefix("color-").filter(|s| !s.is_empty()) else {
            continue;
        };
        if let Some(target) = value
            .trim()
            .strip_prefix("var(--")
            .and_then(|v| v.strip_suffix(')'))
            .filter(|t| !t.contains([',', '(', ' ']))
        {
            classes.insert(target.to_string(), suffix.to_string());
        }
    }
    for name in light.keys().chain(dark.keys()) {
        if let Some(suffix) = name.strip_prefix("color-").filter(|s| !s.is_empty()) {
            classes.entry(name.clone()).or_insert_with(|| suffix.to_string());
        }
    }
    classes
}

#[cfg(test)]
mod tests {
    use super::*;

    const GLOBALS: &str = r#"
@import "tailwindcss";
@custom-variant dark (&:is(.dark *));

:root {
  --radius: 0.625rem;
  --background: oklch(1 0 0);
  --primary: oklch(0.205 0 0); /* near black */
  --border: oklch(0.922 0 0) !important;
}

.dark {
  --background: oklch(0.145 0 0);
  --primary: oklch(0.922 0 0);
}

@theme inline {
  --color-background: var(--background);
  --color-primary: var(--primary);
  --radius-lg: var(--radius);
}

@layer base {
  * { @apply border-border; }
}
"#;

    #[test]
    fn parses_shadcn_globals() {
        let (light, dark) = parse_css_vars(GLOBALS);
        assert_eq!(light["primary"], "oklch(0.205 0 0)");
        assert_eq!(light["border"], "oklch(0.922 0 0)");
        assert_eq!(light["color-primary"], "var(--primary)");
        assert_eq!(dark["primary"], "oklch(0.922 0 0)");
        assert_eq!(dark["background"], "oklch(0.145 0 0)");
        assert!(!dark.contains_key("radius"));
        let classes = tailwind_classes(&light, &dark);
        assert_eq!(classes["primary"], "primary");
        assert_eq!(classes["background"], "background");
        assert_eq!(classes["color-primary"], "primary");
    }

    #[test]
    fn parses_media_dark() {
        let css = r#"
:root { --bg: #fff; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #000; }
}
[data-theme='dark'] { --fg: #eee; }
"#;
        let (light, dark) = parse_css_vars(css);
        assert_eq!(light["bg"], "#fff");
        assert_eq!(dark["bg"], "#000");
        assert_eq!(dark["fg"], "#eee");
    }

    #[test]
    fn resolve_follows_chain() {
        let (light, dark) = parse_css_vars(GLOBALS);
        assert_eq!(
            resolve("color-primary", &light, &dark, Mode::Light).as_deref(),
            Some("oklch(0.205 0 0)")
        );
        assert_eq!(
            resolve("--color-primary", &light, &dark, Mode::Dark).as_deref(),
            Some("oklch(0.922 0 0)")
        );
        let (l, d) = parse_css_vars(
            ":root { --a: hsl(var(--h) 50% 50%); --h: 200; --b: var(--missing, var(--h)); --c: var(--nope); }",
        );
        assert_eq!(resolve("a", &l, &d, Mode::Light).as_deref(), Some("hsl(200 50% 50%)"));
        assert_eq!(resolve("b", &l, &d, Mode::Light).as_deref(), Some("200"));
        assert_eq!(resolve("c", &l, &d, Mode::Light), None);
    }

    #[test]
    fn resolve_stops_on_loop() {
        let (l, d) = parse_css_vars(":root { --a: var(--b); --b: var(--a); }");
        assert_eq!(resolve("a", &l, &d, Mode::Light), None);
    }

    #[test]
    fn autodetect_skips_node_modules() {
        let dir = std::env::temp_dir().join(format!("ava-tokens-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        for (path, css) in [
            ("src/app/globals.css", ":root { --primary: red; }"),
            ("node_modules/lib/theme.css", ":root { --primary: blue; }"),
            (".hidden/theme.css", ":root { --primary: blue; }"),
            ("src/plain.css", "a { color: red; }"),
        ] {
            let file = dir.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, css).unwrap();
        }
        let tokens = read_repo_tokens(&dir, &[]);
        assert_eq!(tokens.files, vec!["src/app/globals.css"]);
        assert_eq!(tokens.light["primary"], "red");
        let picked = read_repo_tokens(&dir, &["node_modules/lib/theme.css".to_string()]);
        assert_eq!(picked.light["primary"], "blue");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn theme_files_outside_root_refused() {
        let base = std::env::temp_dir().join(format!("ava-tokens-out-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let root = base.join("repo");
        fs::create_dir_all(&root).unwrap();
        fs::write(base.join("x.css"), ":root { --x: 1; }").unwrap();
        fs::write(root.join("ok.css"), ":root { --y: 2; }").unwrap();
        let outside = base.join("x.css").to_string_lossy().into_owned();
        let files = ["../x.css".to_string(), outside, "ok.css".to_string()];
        let tokens = read_repo_tokens(&root, &files);
        assert_eq!(tokens.files, vec!["ok.css"]);
        assert!(!tokens.light.contains_key("x"));
        assert_eq!(tokens.light["y"], "2");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn strings_do_not_break_blocks() {
        for css in [
            ".a{content:\"{\";}\n:root{--x:1}",
            ".a{content:\"(\";}\n:root{--x:1}",
            ".a{content:'\\'}';}\n:root{--x:1}",
        ] {
            let (light, _) = parse_css_vars(css);
            assert_eq!(light.get("x").map(String::as_str), Some("1"), "{css}");
        }
    }

    #[test]
    fn dark_descendant_selectors_ignored() {
        let (light, dark) =
            parse_css_vars(".dark .card{--c:1}\n.dark\\:bg-x{--d:1}\n:root.dark{--e:2}\nhtml.dark{--f:3}");
        for name in ["c", "d"] {
            assert!(!light.contains_key(name) && !dark.contains_key(name));
        }
        assert_eq!(dark["e"], "2");
        assert_eq!(dark["f"], "3");
    }
}
