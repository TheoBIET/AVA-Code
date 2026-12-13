//! Design to code: a deterministic export of a node to React + Tailwind or to plain HTML with inline styles. The
//! sizing rules mirror CSS flexbox exactly, so what the canvas shows is what this code produces.
//!
//! Only the first fill, the first stroke and the first font colour of a node are used; the code is a starting point
//! that an agent adapts to the repository's own components.

use std::collections::BTreeSet;

use serde::Deserialize;

use super::change::Mode;
use super::model::{
    Align, Direction, Doc, Fill, ImageFit, Justify, LayoutMode, Node, NodeType, Shadow, SizeMode, Stroke, StrokeAlign,
    TextAlign,
};
use super::tokens::{RepoTokens, resolve};

/// What the code is written in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    React,
    Html,
}

/// What a node sits in, which decides what `fill` means for it.
#[derive(Clone, Copy, PartialEq)]
enum Parent {
    /// No parent: a screen, sized in pixels.
    Screen,
    /// A frame without flex, or an absolute child: `fill` is the whole parent.
    Plain,
    /// A flex frame; `fill` shares the main axis and stretches across the other.
    Flex(Direction),
}

/// A node's style as pairs of a Tailwind class and the CSS declaration it stands for. Either may be empty.
#[derive(Default)]
struct Style(Vec<(String, String)>);

impl Style {
    fn add(&mut self, class: impl Into<String>, css: impl Into<String>) {
        self.0.push((class.into(), css.into()));
    }

    fn classes(&self) -> String {
        let all: Vec<&str> = self
            .0
            .iter()
            .map(|(c, _)| c.as_str())
            .filter(|c| !c.is_empty())
            .collect();
        all.join(" ")
    }

    fn css(&self) -> String {
        let all: Vec<&str> = self
            .0
            .iter()
            .map(|(_, c)| c.as_str())
            .filter(|c| !c.is_empty())
            .collect();
        all.join(";")
    }
}

/// The code for `node` and everything inside it. React gives a component (with its `@getnothing/icons` import), Html
/// gives markup with inline styles after a `<style>` block of the tokens it uses, its icons in Phosphor's web font
/// (`@phosphor-icons/web`: getnothing draws Phosphor's icons under the same names). An icon a design named before
/// getnothing, with a Lucide name getnothing lacks, stays Lucide's.
pub fn generate(doc: &Doc, node: &str, tokens: &RepoTokens, format: Format) -> Result<String, String> {
    let root = doc
        .nodes
        .get(node)
        .ok_or_else(|| format!("Node \"{node}\" not found."))?;
    if !root.visible {
        return Err(format!("Node \"{node}\" is hidden."));
    }
    let mut g = Gen {
        doc,
        tokens,
        format,
        imports: BTreeSet::new(),
        lucide: BTreeSet::new(),
    };
    let base = if format == Format::React { 4 } else { 0 };
    let body = g.element(root, base, 0)?;
    Ok(match format {
        Format::React => {
            let mut out = String::new();
            for (names, from) in [(&g.imports, "@getnothing/icons"), (&g.lucide, "lucide-react")] {
                if !names.is_empty() {
                    let names: Vec<&str> = names.iter().map(String::as_str).collect();
                    out.push_str(&format!("import {{ {} }} from '{from}';\n", names.join(", ")));
                }
            }
            if !g.imports.is_empty() || !g.lucide.is_empty() {
                out.push('\n');
            }
            out.push_str(&format!(
                "export function {}() {{\n  return (\n{body}\n  );\n}}\n",
                component_name(root)
            ));
            out
        }
        Format::Html => format!("{}\n{body}\n", g.style_block(&body)),
    })
}

struct Gen<'a> {
    doc: &'a Doc,
    tokens: &'a RepoTokens,
    format: Format,
    /// getnothing's components the code uses.
    imports: BTreeSet<String>,
    /// Lucide's, for names getnothing lacks.
    lucide: BTreeSet<String>,
}

impl Gen<'_> {
    fn parent_of(&self, node: &Node) -> Parent {
        let Some(parent) = node.parent.as_deref() else {
            return Parent::Screen;
        };
        if node.absolute {
            return Parent::Plain;
        }
        match self.doc.nodes.get(parent).and_then(|p| p.layout.as_ref()) {
            Some(l) if l.mode == LayoutMode::Flex => Parent::Flex(l.direction),
            _ => Parent::Plain,
        }
    }

    /// The `className` (React) or `style` (HTML) attribute, with its leading space; empty when there is nothing in it.
    fn attrs(&self, style: &Style) -> String {
        match self.format {
            Format::React => match style.classes() {
                c if c.is_empty() => String::new(),
                c => format!(" className=\"{c}\""),
            },
            Format::Html => match style.css() {
                c if c.is_empty() => String::new(),
                c => format!(" style=\"{}\"", c.replace('"', "&quot;")),
            },
        }
    }

    /// One element and its children, each line indented by `indent` spaces.
    fn element(&mut self, node: &Node, indent: usize, depth: usize) -> Result<String, String> {
        if depth > 200 {
            return Err("The design is nested too deeply.".into());
        }
        let parent = self.parent_of(node);
        let style = self.style_of(node, parent);
        let pad = " ".repeat(indent);
        let react = self.format == Format::React;
        match node.r#type {
            NodeType::Text => {
                let tag = if parent == Parent::Flex(Direction::Row) {
                    "span"
                } else {
                    "p"
                };
                // JSX collapses a line break in text into a space, so React gets `<br />`; HTML keeps it for `pre-line`.
                let lines: Vec<String> = node
                    .text
                    .as_deref()
                    .unwrap_or("")
                    .split('\n')
                    .map(|l| escape(l, react))
                    .collect();
                let text = lines.join(if react { "<br />" } else { "\n" });
                Ok(format!("{pad}<{tag}{}>{text}</{tag}>", self.attrs(&style)))
            }
            NodeType::Image => {
                let src = format!("/{}", node.src.as_deref().unwrap_or(""));
                let alt = node.name.replace('"', "&quot;");
                Ok(format!(
                    "{pad}<img src=\"{src}\" alt=\"{alt}\"{} />",
                    self.attrs(&style)
                ))
            }
            NodeType::Icon => {
                let icon = node.icon.as_deref().unwrap_or("circle");
                let name = format!("{}Icon", pascal(icon, "Circle"));
                let ours = getnothing_has(icon);
                let variant = icon_variant(node.icon_stroke);
                if react && ours {
                    self.imports.insert(name.clone());
                    let variant = if variant == "regular" {
                        String::new()
                    } else {
                        format!(" variant=\"{variant}\"")
                    };
                    Ok(format!("{pad}<{name}{}{variant} />", self.attrs(&style)))
                } else if react {
                    let stroke = node.icon_stroke.unwrap_or(2.0);
                    self.lucide.insert(name.clone());
                    Ok(format!(
                        "{pad}<{name}{} strokeWidth={{{}}} />",
                        self.attrs(&style),
                        fmt(stroke)
                    ))
                } else if ours {
                    // The web font draws at its font size.
                    let mut style = style;
                    let size = fmt(node.width.or(node.height).unwrap_or(24.0));
                    style.add("", format!("font-size:{size}px"));
                    let weight = if variant == "regular" {
                        "ph".to_string()
                    } else {
                        format!("ph-{variant}")
                    };
                    Ok(format!(
                        "{pad}<i class=\"{weight} ph-{icon}\"{}></i>",
                        self.attrs(&style)
                    ))
                } else {
                    let icon = icon.replace('"', "");
                    Ok(format!("{pad}<i data-lucide=\"{icon}\"{}></i>", self.attrs(&style)))
                }
            }
            NodeType::Frame | NodeType::Rect | NodeType::Ellipse => {
                let mut kids = Vec::new();
                for id in &node.children {
                    if let Some(child) = self.doc.nodes.get(id).filter(|c| c.visible) {
                        kids.push(self.element(child, indent + 2, depth + 1)?);
                    }
                }
                if kids.is_empty() {
                    return Ok(if react {
                        format!("{pad}<div{} />", self.attrs(&style))
                    } else {
                        format!("{pad}<div{}></div>", self.attrs(&style))
                    });
                }
                Ok(format!(
                    "{pad}<div{}>\n{}\n{pad}</div>",
                    self.attrs(&style),
                    kids.join("\n")
                ))
            }
        }
    }

    /// Everything the node looks like, in a stable order: layout, sizing, spacing, colours, border, radius, effects,
    /// text.
    fn style_of(&self, node: &Node, parent: Parent) -> Style {
        let mut s = Style::default();
        let is_frame = node.r#type == NodeType::Frame;

        // Layout and position.
        if node.absolute && node.parent.is_some() {
            s.add("absolute", "position:absolute");
            s.add(
                format!("left-[{}px]", fmt(node.x.unwrap_or(0.0))),
                format!("left:{}px", fmt(node.x.unwrap_or(0.0))),
            );
            s.add(
                format!("top-[{}px]", fmt(node.y.unwrap_or(0.0))),
                format!("top:{}px", fmt(node.y.unwrap_or(0.0))),
            );
        } else if is_frame {
            let has_absolute = node
                .children
                .iter()
                .any(|c| self.doc.nodes.get(c).is_some_and(|c| c.absolute && c.visible));
            let flex = node.layout.as_ref().filter(|l| l.mode == LayoutMode::Flex);
            if flex.is_none() || has_absolute {
                s.add("relative", "position:relative");
            }
        }
        let flex = node.layout.as_ref().filter(|l| is_frame && l.mode == LayoutMode::Flex);
        if let Some(l) = flex {
            s.add("flex", "display:flex");
            if l.direction == Direction::Column {
                s.add("flex-col", "flex-direction:column");
            } else {
                s.add("", "flex-direction:row");
            }
            if l.wrap {
                s.add("flex-wrap", "flex-wrap:wrap");
            }
            match l.align {
                Align::Start => s.add("items-start", "align-items:flex-start"),
                Align::Center => s.add("items-center", "align-items:center"),
                Align::End => s.add("items-end", "align-items:flex-end"),
                Align::Stretch => {}
            }
            match l.justify {
                Justify::Start => {}
                Justify::Center => s.add("justify-center", "justify-content:center"),
                Justify::End => s.add("justify-end", "justify-content:flex-end"),
                Justify::Between => s.add("justify-between", "justify-content:space-between"),
            }
        }

        // Sizing.
        if node.r#type == NodeType::Icon {
            let size = fmt(node.width.or(node.height).unwrap_or(24.0));
            s.add(format!("size-[{size}px]"), format!("width:{size}px;height:{size}px"));
            s.add("shrink-0", "flex-shrink:0");
        } else {
            self.size_axis(&mut s, node, parent, true);
            self.size_axis(&mut s, node, parent, false);
        }
        for (v, class, css) in [
            (node.min_width, "min-w", "min-width"),
            (node.max_width, "max-w", "max-width"),
            (node.min_height, "min-h", "min-height"),
            (node.max_height, "max-h", "max-height"),
        ] {
            if let Some(v) = v {
                s.add(format!("{class}-[{}px]", fmt(v)), format!("{css}:{}px", fmt(v)));
            }
        }

        // Spacing.
        if let Some(l) = flex {
            if l.gap != 0.0 {
                s.add(spacing("gap", l.gap), format!("gap:{}px", fmt(l.gap)));
            }
            padding(&mut s, l.padding);
        }

        // Colours.
        match node.r#type {
            NodeType::Text | NodeType::Icon => {
                if let Some(c) = node
                    .fills
                    .first()
                    .and_then(|f| f.color.as_deref().map(|c| (c, f.opacity)))
                {
                    let (class, value) = self.colour("text", c.0, c.1, true);
                    s.add(class, format!("color:{value}"));
                }
            }
            NodeType::Image => {}
            _ => {
                if let Some(f) = node.fills.first() {
                    self.background(&mut s, f);
                }
            }
        }

        // Border: centre and outside strokes here, inside ones join the shadows below.
        let stroke = node.strokes.first().filter(|k| k.width > 0.0);
        if let Some(k) = stroke {
            self.border(&mut s, k);
        }

        // Radius.
        if node.r#type == NodeType::Ellipse {
            s.add("rounded-full", "border-radius:9999px");
        } else if node.radius.iter().any(|r| *r != 0.0) {
            let [tl, tr, br, bl] = node.radius;
            if tl == tr && tr == br && br == bl {
                s.add(
                    format!("rounded-[{}px]", fmt(tl)),
                    format!("border-radius:{}px", fmt(tl)),
                );
            } else {
                for (r, class) in [(tl, "tl"), (tr, "tr"), (br, "br"), (bl, "bl")] {
                    if r != 0.0 {
                        let corner = match class {
                            "tl" => "top-left",
                            "tr" => "top-right",
                            "br" => "bottom-right",
                            _ => "bottom-left",
                        };
                        s.add(
                            format!("rounded-{class}-[{}px]", fmt(r)),
                            format!("border-{corner}-radius:{}px", fmt(r)),
                        );
                    }
                }
            }
        }

        // Effects.
        let mut shadows: Vec<String> = Vec::new();
        if let Some(k) = stroke.filter(|k| k.align == StrokeAlign::Inside) {
            shadows.push(format!(
                "inset 0px 0px 0px {}px {}",
                fmt(k.width),
                self.colour_value(&k.color, 1.0)
            ));
        }
        shadows.extend(node.shadows.iter().map(|sh| self.shadow(sh)));
        if !shadows.is_empty() {
            let class: Vec<String> = shadows.iter().map(|x| x.replace(' ', "_")).collect();
            s.add(
                format!("shadow-[{}]", class.join(",")),
                format!("box-shadow:{}", shadows.join(", ")),
            );
        }
        if node.opacity < 1.0 {
            s.add(
                format!("opacity-[{}]", fmt(node.opacity)),
                format!("opacity:{}", fmt(node.opacity)),
            );
        }
        if node.r#type == NodeType::Image {
            let (class, css) = match node.fit.unwrap_or(ImageFit::Cover) {
                ImageFit::Cover => ("object-cover", "object-fit:cover"),
                ImageFit::Contain => ("object-contain", "object-fit:contain"),
                ImageFit::Fill => ("object-fill", "object-fit:fill"),
            };
            s.add(class, css);
        }

        // Text.
        if node.r#type == NodeType::Text {
            self.typography(&mut s, node);
        }
        s
    }

    /// Width (`horizontal`) or height. `fill` on the parent's main axis is `flex: 1 1 0` that may shrink, across it a
    /// stretch; `hug` fits the content; `fixed` is pixels (or hug when the node has no size).
    fn size_axis(&self, s: &mut Style, node: &Node, parent: Parent, horizontal: bool) {
        let (dim, css, min, mode, size) = if horizontal {
            ("w", "width", "min-w-0", node.sizing.h, node.width)
        } else {
            ("h", "height", "min-h-0", node.sizing.v, node.height)
        };
        let main = matches!(parent, Parent::Flex(d) if (d == Direction::Row) == horizontal);
        let fixed = |s: &mut Style, px: f64| {
            s.add(format!("{dim}-[{}px]", fmt(px)), format!("{css}:{}px", fmt(px)));
        };
        let hug = |s: &mut Style| s.add(format!("{dim}-fit"), format!("{css}:fit-content"));
        let mode = if parent == Parent::Screen {
            SizeMode::Fixed
        } else {
            mode
        };
        match (mode, parent) {
            (SizeMode::Fill, Parent::Flex(_)) if main => {
                s.add("flex-1", "flex:1 1 0");
                s.add(min, format!("min-{css}:0"));
            }
            (SizeMode::Fill, Parent::Flex(_)) => s.add("self-stretch", "align-self:stretch"),
            (SizeMode::Fill, _) => s.add(format!("{dim}-full"), format!("{css}:100%")),
            (SizeMode::Fixed, _) if size.is_some() => {
                fixed(s, size.unwrap_or(0.0));
                if main {
                    s.add("shrink-0", "flex-shrink:0");
                }
            }
            _ => {
                hug(s);
                if main {
                    s.add("shrink-0", "flex-shrink:0");
                }
            }
        }
    }

    /// The Tailwind class and the CSS value of a colour for a property (`bg`, `text`, `border`, `outline`). A token
    /// that maps to a Tailwind colour becomes `bg-primary` (`bg-primary/50` with opacity), any other token an
    /// arbitrary `var(--x)`, a literal an arbitrary value. `hint` names the type of an arbitrary `var()`, where
    /// Tailwind would otherwise guess between a colour and a size.
    fn colour(&self, prefix: &str, color: &str, opacity: f64, hint: bool) -> (String, String) {
        let value = self.colour_value(color, opacity);
        let pct = (opacity * 100.0).round() as i64;
        let class = match parse_var(color) {
            Some(name) => match self.tokens.classes.get(name) {
                Some(suffix) if opacity < 1.0 => format!("{prefix}-{suffix}/{pct}"),
                Some(suffix) => format!("{prefix}-{suffix}"),
                None if opacity < 1.0 => format!("{prefix}-[{}]", value.replace(' ', "_")),
                None if hint => format!("{prefix}-[color:{value}]"),
                None => format!("{prefix}-[{value}]"),
            },
            None => format!("{prefix}-[{}]", value.replace(' ', "_")),
        };
        (class, value)
    }

    /// The colour as CSS, mixed with transparent when `opacity` is below 1.
    fn colour_value(&self, color: &str, opacity: f64) -> String {
        let pct = (opacity * 100.0).round() as i64;
        if opacity < 1.0 {
            format!("color-mix(in oklab, {color} {pct}%, transparent)")
        } else {
            color.to_string()
        }
    }

    fn background(&self, s: &mut Style, fill: &Fill) {
        if let Some(g) = &fill.gradient {
            let stops: Vec<String> = g
                .stops
                .iter()
                .map(|st| format!("{} {}%", st.color, fmt(st.at * 100.0)))
                .collect();
            let value = format!("linear-gradient({}deg, {})", fmt(g.angle), stops.join(", "));
            let class = value.replace(", ", ",").replace(' ', "_");
            s.add(format!("bg-[{class}]"), format!("background:{value}"));
        } else if let Some(c) = &fill.color {
            let (class, value) = self.colour("bg", c, fill.opacity, false);
            s.add(class, format!("background-color:{value}"));
        }
    }

    fn border(&self, s: &mut Style, k: &Stroke) {
        let width = fmt(k.width);
        let value = self.colour_value(&k.color, 1.0);
        match k.align {
            StrokeAlign::Center => {
                let class = if k.width == 1.0 {
                    "border".to_string()
                } else {
                    format!("border-[{width}px]")
                };
                s.add(class, format!("border:{width}px solid {value}"));
                s.add(self.colour("border", &k.color, 1.0, true).0, "");
            }
            StrokeAlign::Outside => {
                s.add(
                    format!("outline outline-[{width}px]"),
                    format!("outline:{width}px solid {value}"),
                );
                s.add(self.colour("outline", &k.color, 1.0, true).0, "");
            }
            StrokeAlign::Inside => {}
        }
    }

    fn shadow(&self, sh: &Shadow) -> String {
        format!(
            "{}{}px {}px {}px {}px {}",
            if sh.inset { "inset " } else { "" },
            fmt(sh.x),
            fmt(sh.y),
            fmt(sh.blur),
            fmt(sh.spread),
            self.colour_value(&sh.color, 1.0)
        )
    }

    fn typography(&self, s: &mut Style, node: &Node) {
        if let Some(f) = &node.font {
            let family = f.family.trim();
            match parse_var(family) {
                Some("font-sans") => s.add("font-sans", "font-family:var(--font-sans)"),
                Some(name) => s.add(
                    format!("font-[family-name:var(--{name})]"),
                    format!("font-family:var(--{name})"),
                ),
                None if !family.is_empty() => {
                    let plain = family.trim_matches(['\'', '"']);
                    let css = if plain.contains(',') {
                        plain.to_string()
                    } else {
                        format!("'{plain}'")
                    };
                    s.add(
                        format!("font-[{}]", css.replace(' ', "_")),
                        format!("font-family:{css}"),
                    );
                }
                None => {}
            }
            s.add(
                format!("text-[{}px]", fmt(f.size)),
                format!("font-size:{}px", fmt(f.size)),
            );
            let weight = match f.weight {
                100 => "font-thin".to_string(),
                200 => "font-extralight".to_string(),
                300 => "font-light".to_string(),
                400 => "font-normal".to_string(),
                500 => "font-medium".to_string(),
                600 => "font-semibold".to_string(),
                700 => "font-bold".to_string(),
                800 => "font-extrabold".to_string(),
                900 => "font-black".to_string(),
                w => format!("font-[{w}]"),
            };
            s.add(weight, format!("font-weight:{}", f.weight));
            if f.italic {
                s.add("italic", "font-style:italic");
            }
            if let Some(lh) = f.line_height {
                s.add(format!("leading-[{}]", fmt(lh)), format!("line-height:{}", fmt(lh)));
            }
            if let Some(ls) = f.letter_spacing {
                s.add(
                    format!("tracking-[{}px]", fmt(ls)),
                    format!("letter-spacing:{}px", fmt(ls)),
                );
            }
        }
        match node.text_align {
            Some(TextAlign::Center) => s.add("text-center", "text-align:center"),
            Some(TextAlign::Right) => s.add("text-right", "text-align:right"),
            _ => {}
        }
        if node.text.as_deref().is_some_and(|t| t.contains('\n')) {
            s.add("whitespace-pre-line", "white-space:pre-line");
        }
    }

    /// The `<style>` block of an HTML export: the tokens the body uses, as their light values, zero margins and border-box sizing
    /// (what Tailwind's preflight does for the React export).
    fn style_block(&self, body: &str) -> String {
        let mut names = BTreeSet::new();
        let mut rest = body;
        while let Some(at) = rest.find("var(--") {
            rest = &rest[at + 6..];
            let end = rest.find([')', ',']).unwrap_or(rest.len());
            names.insert(rest[..end].trim().to_string());
        }
        let mut vars = String::new();
        for name in &names {
            let value = resolve(name, &self.tokens.light, &self.tokens.dark, Mode::Light)
                .or_else(|| resolve(name, &self.doc.tokens.light, &self.doc.tokens.dark, Mode::Light));
            if let Some(v) = value {
                vars.push_str(&format!("--{name}:{v};"));
            }
        }
        format!("<style>:root{{{vars}}}*{{margin:0;box-sizing:border-box}}</style>")
    }
}

/// `padding` as Tailwind classes: all equal, vertical and horizontal pairs, or per side; zeros left out.
fn padding(s: &mut Style, [t, r, b, l]: [f64; 4]) {
    if t == 0.0 && r == 0.0 && b == 0.0 && l == 0.0 {
        return;
    }
    let css = format!("padding:{}px {}px {}px {}px", fmt(t), fmt(r), fmt(b), fmt(l));
    if t == r && r == b && b == l {
        s.add(spacing("p", t), format!("padding:{}px", fmt(t)));
    } else if t == b && l == r {
        let mut classes = Vec::new();
        if t != 0.0 {
            classes.push(spacing("py", t));
        }
        if l != 0.0 {
            classes.push(spacing("px", l));
        }
        s.add(classes.join(" "), css);
    } else {
        let classes: Vec<String> = [("pt", t), ("pr", r), ("pb", b), ("pl", l)]
            .into_iter()
            .filter(|(_, v)| *v != 0.0)
            .map(|(p, v)| spacing(p, v))
            .collect();
        s.add(classes.join(" "), css);
    }
}

/// A class on Tailwind's spacing scale (a multiple of 4 is `value / 4`), else an arbitrary value.
fn spacing(prefix: &str, v: f64) -> String {
    if v > 0.0 && v.fract() == 0.0 && (v as i64) % 4 == 0 {
        format!("{prefix}-{}", (v as i64) / 4)
    } else {
        format!("{prefix}-[{}px]", fmt(v))
    }
}

/// A number without a trailing `.0`, rounded to three decimals.
fn fmt(v: f64) -> String {
    if v.fract() == 0.0 {
        return format!("{}", v as i64);
    }
    let s = format!("{v:.3}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// The token name of a plain `var(--name)`; a `var()` with a fallback is treated as a literal.
fn parse_var(color: &str) -> Option<&str> {
    let name = color.trim().strip_prefix("var(--")?.strip_suffix(')')?;
    (!name.is_empty() && !name.contains([',', '(', ')', ' '])).then_some(name)
}

/// Text as JSX (braces too) or as HTML.
fn escape(text: &str, jsx: bool) -> String {
    let mut out = String::new();
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '{' if jsx => out.push_str("{'{'}"),
            '}' if jsx => out.push_str("{'}'}"),
            c => out.push(c),
        }
    }
    out
}

/// `log-in` and `Login screen` as `LogIn` and `LoginScreen`; non-alphanumerics split words and are dropped.
/// getnothing's icon names (`@getnothing/icons`'s `metadata.json`), one a line, sorted; a test in the UI keeps it in step.
const ICON_NAMES: &str = include_str!("icon_names.txt");

/// Whether getnothing has an icon by this name; a design made before it may hold a Lucide name it lacks.
fn getnothing_has(name: &str) -> bool {
    ICON_NAMES.lines().any(|l| l == name)
}

/// The getnothing style closest to a stroke width on a 24 px grid, as `iconVariant` in `lib/design/iconNames.ts`.
fn icon_variant(stroke: Option<f64>) -> &'static str {
    match stroke {
        None => "regular",
        Some(s) if s < 0.94 => "thin",
        Some(s) if s < 1.31 => "light",
        Some(s) if s < 1.88 => "regular",
        Some(_) => "bold",
    }
}

fn pascal(name: &str, fallback: &str) -> String {
    let mut out = String::new();
    for word in name.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()) {
        let mut chars = word.chars();
        if let Some(first) = chars.next() {
            out.extend(first.to_uppercase());
            out.push_str(chars.as_str());
        }
    }
    if out.is_empty() { fallback.to_string() } else { out }
}

/// The component's name: the node's name in PascalCase, with `Screen` in front when it starts with a digit.
fn component_name(node: &Node) -> String {
    let name = pascal(&node.name, "Design");
    if name.starts_with(|c: char| c.is_ascii_digit()) {
        format!("Screen{name}")
    } else {
        name
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn doc(nodes: serde_json::Value, page: &[&str]) -> Doc {
        let mut d = Doc::new();
        d.pages[0].children = page.iter().map(|s| s.to_string()).collect();
        d.nodes = serde_json::from_value(nodes).unwrap();
        d.validate().unwrap();
        d
    }

    fn tokens() -> RepoTokens {
        let mut t = RepoTokens::default();
        for (k, v) in [
            ("background", "#ffffff"),
            ("foreground", "#0a0a0a"),
            ("primary", "#171717"),
            ("primary-foreground", "#fafafa"),
            ("font-sans", "Inter, sans-serif"),
        ] {
            t.light.insert(k.into(), v.into());
        }
        for k in ["background", "foreground", "primary", "primary-foreground"] {
            t.classes.insert(k.into(), k.into());
        }
        t
    }

    fn login() -> Doc {
        doc(
            json!({
                "s1": { "id": "s1", "type": "frame", "name": "Login", "width": 390, "height": 844,
                    "layout": { "mode": "flex", "direction": "column", "gap": 16, "padding": [24, 24, 24, 24], "align": "stretch" },
                    "fills": [{ "color": "var(--background)" }], "children": ["t1", "b1"] },
                "t1": { "id": "t1", "type": "text", "parent": "s1", "text": "Welcome back",
                    "font": { "family": "var(--font-sans)", "size": 24, "weight": 600, "lineHeight": 1.2 },
                    "fills": [{ "color": "var(--foreground)" }], "sizing": { "h": "fill", "v": "hug" } },
                "b1": { "id": "b1", "type": "frame", "name": "Button", "parent": "s1",
                    "sizing": { "h": "fill", "v": "hug" },
                    "layout": { "mode": "flex", "direction": "row", "gap": 8, "padding": [12, 16, 12, 16], "align": "center", "justify": "center" },
                    "fills": [{ "color": "var(--primary)" }], "radius": [8, 8, 8, 8], "children": ["i1", "t2"] },
                "i1": { "id": "i1", "type": "icon", "parent": "b1", "icon": "sign-in", "width": 20, "height": 20,
                    "fills": [{ "color": "var(--primary-foreground)" }] },
                "t2": { "id": "t2", "type": "text", "parent": "b1", "text": "Sign in",
                    "font": { "family": "var(--font-sans)", "size": 14, "weight": 500 },
                    "fills": [{ "color": "var(--primary-foreground)" }], "sizing": { "h": "hug", "v": "hug" } }
            }),
            &["s1"],
        )
    }

    #[test]
    fn login_screen_to_react() {
        let out = generate(&login(), "s1", &tokens(), Format::React).unwrap();
        let expected = r#"import { SignInIcon } from '@getnothing/icons';

export function Login() {
  return (
    <div className="flex flex-col w-[390px] h-[844px] gap-4 p-6 bg-background">
      <p className="self-stretch h-fit shrink-0 text-foreground font-sans text-[24px] font-semibold leading-[1.2]">Welcome back</p>
      <div className="flex items-center justify-center self-stretch h-fit shrink-0 gap-2 py-3 px-4 bg-primary rounded-[8px]">
        <SignInIcon className="size-[20px] shrink-0 text-primary-foreground" />
        <span className="w-fit shrink-0 h-fit text-primary-foreground font-sans text-[14px] font-medium">Sign in</span>
      </div>
    </div>
  );
}
"#;
        assert_eq!(out, expected);
    }

    #[test]
    fn arbitrary_values_when_off_scale() {
        let d = doc(
            json!({
                "a": { "id": "a", "type": "frame", "name": "3 cards", "width": 100, "height": 50,
                    "layout": { "mode": "flex", "gap": 18, "padding": [4, 10, 4, 10], "wrap": true, "justify": "between" },
                    "radius": [12, 0, 0, 12], "opacity": 0.5,
                    "fills": [{ "color": "#0f172a" }], "children": ["b"] },
                "b": { "id": "b", "type": "ellipse", "parent": "a", "width": 30, "height": 30, "absolute": true, "x": 5, "y": 6 }
            }),
            &["a"],
        );
        let out = generate(&d, "a", &tokens(), Format::React).unwrap();
        assert!(out.contains("export function Screen3Cards()"), "{out}");
        assert!(
            out.contains(
                "className=\"relative flex flex-col flex-wrap items-start justify-between w-[100px] h-[50px] gap-[18px] py-1 px-[10px] bg-[#0f172a] rounded-tl-[12px] rounded-bl-[12px] opacity-[0.5]\""
            ),
            "{out}"
        );
        assert!(
            out.contains("className=\"absolute left-[5px] top-[6px] w-[30px] h-[30px] rounded-full\""),
            "{out}"
        );
    }

    #[test]
    fn html_format_uses_inline_style() {
        let out = generate(&login(), "s1", &tokens(), Format::Html).unwrap();
        assert!(out.starts_with("<style>:root{"), "{out}");
        assert!(out.contains("--background:#ffffff;"), "{out}");
        assert!(
            out.contains(
                "<div style=\"display:flex;flex-direction:column;width:390px;height:844px;gap:16px;padding:24px;background-color:var(--background)\">"
            ),
            "{out}"
        );
        assert!(out.contains("<span style=\"width:fit-content;flex-shrink:0;"), "{out}");
        assert!(!out.contains("className"), "{out}");
    }

    #[test]
    fn unknown_token_uses_arbitrary_var() {
        let d = doc(
            json!({
                "a": { "id": "a", "type": "frame", "width": 10, "height": 10,
                    "fills": [{ "color": "var(--brand)" }, { "color": "#000" }],
                    "strokes": [{ "color": "var(--ring)", "width": 2, "align": "center" }], "children": ["t"] },
                "t": { "id": "t", "type": "text", "parent": "a", "text": "a < b & {c}",
                    "fills": [{ "color": "var(--primary)", "opacity": 0.5 }] }
            }),
            &["a"],
        );
        let out = generate(&d, "a", &tokens(), Format::React).unwrap();
        assert!(out.contains("bg-[var(--brand)]"), "{out}");
        assert!(out.contains("border-[2px] border-[color:var(--ring)]"), "{out}");
        assert!(out.contains("text-primary/50"), "{out}");
        assert!(out.contains("a &lt; b &amp; {'{'}c{'}'}"), "{out}");
    }

    fn hello_doc() -> Doc {
        doc(
            json!({
                "a": { "id": "a", "type": "frame", "children": ["t"] },
                "t": { "id": "t", "type": "text", "parent": "a", "text": "Hello\nworld" }
            }),
            &["a"],
        )
    }

    fn icons(icon: &str, stroke: Option<f64>) -> Doc {
        doc(
            json!({
                "a": { "id": "a", "type": "frame", "children": ["i"] },
                "i": { "id": "i", "type": "icon", "parent": "a", "icon": icon, "iconStroke": stroke, "width": 16 }
            }),
            &["a"],
        )
    }

    #[test]
    fn icon_weight_follows_its_stroke() {
        let out = generate(&icons("star", Some(2.0)), "a", &tokens(), Format::React).unwrap();
        assert!(
            out.starts_with("import { StarIcon } from '@getnothing/icons';\n\n"),
            "{out}"
        );
        assert!(
            out.contains("<StarIcon className=\"size-[16px] shrink-0\" variant=\"bold\" />"),
            "{out}"
        );
        let html = generate(&icons("star", Some(1.0)), "a", &tokens(), Format::Html).unwrap();
        assert!(
            html.contains(
                "<i class=\"ph-light ph-star\" style=\"width:16px;height:16px;flex-shrink:0;font-size:16px\"></i>"
            ),
            "{html}"
        );
        let html = generate(&icons("star", None), "a", &tokens(), Format::Html).unwrap();
        assert!(html.contains("<i class=\"ph ph-star\""), "{html}");
    }

    #[test]
    fn lucide_names_getnothing_lacks_stay_lucide() {
        let out = generate(&icons("log-in", None), "a", &tokens(), Format::React).unwrap();
        assert!(
            out.starts_with("import { LogInIcon } from 'lucide-react';\n\n"),
            "{out}"
        );
        assert!(
            out.contains("<LogInIcon className=\"size-[16px] shrink-0\" strokeWidth={2} />"),
            "{out}"
        );
        let html = generate(&icons("log-in", None), "a", &tokens(), Format::Html).unwrap();
        assert!(html.contains("<i data-lucide=\"log-in\""), "{html}");
    }

    #[test]
    fn html_resets_margins() {
        let out = generate(&hello_doc(), "a", &tokens(), Format::Html).unwrap();
        assert!(out.contains("*{margin:0;box-sizing:border-box}"), "{out}");
    }

    #[test]
    fn react_keeps_newlines() {
        let out = generate(&hello_doc(), "a", &tokens(), Format::React).unwrap();
        assert!(out.contains(">Hello<br />world</p>"), "{out}");
        let html = generate(&hello_doc(), "a", &tokens(), Format::Html).unwrap();
        assert!(html.contains(">Hello\nworld</p>"), "{html}");
    }

    #[test]
    fn node_not_found_errs() {
        let err = generate(&login(), "nope", &tokens(), Format::React).unwrap_err();
        assert!(err.contains("not found"), "{err}");
    }
}
