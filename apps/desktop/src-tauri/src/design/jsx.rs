//! The JSX of a source file, as much of it as changing an element by hand takes: each element with its classes, its
//! text and the component it is written in; which one is the element picked in a page; and edits to its classes or
//! text that leave the rest of the file as it was, to the byte.

use std::ops::Range;
use std::path::Path;

use oxc_allocator::Allocator;
use oxc_ast::ast::{
    Argument, ArrayExpressionElement, ArrowFunctionExpression, BindingPattern, CallExpression, Expression, Function,
    JSXAttributeItem, JSXAttributeName, JSXAttributeValue, JSXChild, JSXElement, JSXElementName, JSXExpression,
    JSXMemberExpression, JSXMemberExpressionObject, ObjectProperty, ObjectPropertyKind, PropertyKey,
    VariableDeclarator,
};
use oxc_ast_visit::{Visit, walk};
use oxc_parser::Parser;
use oxc_span::{GetSpan, SourceType, Span};
use serde::Deserialize;

type Result<T> = std::result::Result<T, String>;

/// A string of classes in the source: where its content is, and whether the element always has them.
#[derive(Debug, Clone, PartialEq)]
pub struct Literal {
    pub at: Range<usize>,
    pub value: String,
    pub always: bool,
}

/// How an element says its classes.
#[derive(Debug, Clone, PartialEq)]
pub enum Classes {
    /// It says none: an attribute can be written at this offset.
    None(usize),
    /// `className="…"`, or an expression that is one string.
    One(Literal),
    /// A call (`cn("…", open && "…")`): its strings, and where another argument can go.
    Call(Vec<Literal>, usize),
    /// Read from somewhere else (`className={styles.card}`): not ours to change.
    Elsewhere,
}

impl Classes {
    fn literals(&self) -> &[Literal] {
        match self {
            Classes::One(l) => std::slice::from_ref(l),
            Classes::Call(all, _) => all,
            Classes::None(_) | Classes::Elsewhere => &[],
        }
    }

    /// The classes the element always has.
    pub fn always(&self) -> Vec<String> {
        let always = self.literals().iter().filter(|l| l.always);
        always.flat_map(|l| words(&l.value).map(str::to_owned)).collect()
    }
}

/// The text of an element that has nothing else in it.
#[derive(Debug, Clone, PartialEq)]
pub struct Text {
    pub at: Range<usize>,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Site {
    /// As written: `div`, `Button`, `Card.Title`.
    pub name: String,
    /// The offset of its `<`, which names it in its file.
    pub start: usize,
    pub line: usize,
    pub classes: Classes,
    pub text: Option<Text>,
    /// The component it is written in.
    pub component: Option<String>,
    /// The element it is written in, by its place in the list.
    pub parent: Option<usize>,
}

impl Site {
    /// An element of the page (`div`), not a component.
    fn host(&self) -> bool {
        self.name.starts_with(|c: char| c.is_ascii_lowercase()) && !self.name.contains('.')
    }
}

fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split_ascii_whitespace()
}

const fn range(span: Span) -> Range<usize> {
    span.start as usize..span.end as usize
}

/// A string literal's content, without its quotes.
fn quoted(span: Span) -> Range<usize> {
    let r = range(span);
    r.start + 1..r.end - 1
}

struct Finder<'s> {
    source: &'s str,
    sites: Vec<Site>,
    parents: Vec<usize>,
    components: Vec<String>,
}

fn capital(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_uppercase())
}

fn member(m: &JSXMemberExpression) -> String {
    let object = match &m.object {
        JSXMemberExpressionObject::IdentifierReference(i) => i.name.to_string(),
        JSXMemberExpressionObject::MemberExpression(inner) => member(inner),
        JSXMemberExpressionObject::ThisExpression(_) => "this".into(),
    };
    format!("{object}.{}", m.property.name)
}

fn name_of(name: &JSXElementName) -> String {
    match name {
        JSXElementName::Identifier(i) => i.name.to_string(),
        JSXElementName::IdentifierReference(i) => i.name.to_string(),
        JSXElementName::NamespacedName(n) => format!("{}:{}", n.namespace.name, n.name.name),
        JSXElementName::MemberExpression(m) => member(m),
        JSXElementName::ThisExpression(_) => "this".into(),
    }
}

/// The strings of classes in an expression; `always` while nothing decides whether they apply.
fn strings(e: &Expression, always: bool, out: &mut Vec<Literal>) {
    match e {
        Expression::StringLiteral(s) => out.push(Literal {
            at: quoted(s.span),
            value: s.value.to_string(),
            always,
        }),
        Expression::TemplateLiteral(t) => {
            // A piece stuck to an expression (`p-${n}`) is not a class of its own: only whole templates are read.
            if let ([only], true) = (t.quasis.as_slice(), t.expressions.is_empty()) {
                out.push(Literal {
                    at: range(only.span),
                    value: only.value.raw.to_string(),
                    always,
                });
            }
        }
        Expression::ParenthesizedExpression(p) => strings(&p.expression, always, out),
        Expression::TSAsExpression(t) => strings(&t.expression, always, out),
        Expression::ConditionalExpression(c) => {
            strings(&c.consequent, false, out);
            strings(&c.alternate, false, out);
        }
        Expression::LogicalExpression(l) => strings(&l.right, false, out),
        Expression::ArrayExpression(a) => {
            for item in &a.elements {
                if let Some(e) = item_expression(item) {
                    strings(e, always, out);
                }
            }
        }
        Expression::ObjectExpression(o) => {
            for p in &o.properties {
                if let ObjectPropertyKind::ObjectProperty(p) = p
                    && let PropertyKey::StringLiteral(s) = &p.key
                {
                    out.push(Literal {
                        at: quoted(s.span),
                        value: s.value.to_string(),
                        always: false,
                    });
                }
            }
        }
        _ => {}
    }
}

fn item_expression<'a, 'b>(item: &'b ArrayExpressionElement<'a>) -> Option<&'b Expression<'a>> {
    item.as_expression()
}

fn classes_of(e: &Expression) -> Classes {
    match e {
        Expression::ParenthesizedExpression(p) => classes_of(&p.expression),
        Expression::StringLiteral(_) | Expression::TemplateLiteral(_) => {
            let mut one = Vec::new();
            strings(e, true, &mut one);
            one.pop().map_or(Classes::Elsewhere, Classes::One)
        }
        // `cn(…)`, `clsx(…)`: a plain function of class lists. `buttonVariants({ size })` takes none: not one.
        Expression::CallExpression(call) if matches!(call.callee, Expression::Identifier(_)) => {
            let mut all = Vec::new();
            for a in &call.arguments {
                if let Some(e) = Argument::as_expression(a) {
                    strings(e, true, &mut all);
                }
            }
            let lists = |e: &Expression| !matches!(e, Expression::ObjectExpression(_));
            match call.arguments.first().and_then(Argument::as_expression) {
                Some(first) if !all.is_empty() || (lists(first) && call.arguments.len() > 1) => {
                    Classes::Call(all, first.span().end as usize)
                }
                _ => Classes::Elsewhere,
            }
        }
        _ => Classes::Elsewhere,
    }
}

impl Finder<'_> {
    fn classes(&self, element: &JSXElement) -> Classes {
        let opening = &element.opening_element;
        let mut spread = false;
        for item in &opening.attributes {
            let JSXAttributeItem::Attribute(a) = item else {
                spread = true;
                continue;
            };
            if !matches!(&a.name, JSXAttributeName::Identifier(i) if i.name == "className" || i.name == "class") {
                continue;
            }
            return match &a.value {
                Some(JSXAttributeValue::StringLiteral(s)) => Classes::One(Literal {
                    at: quoted(s.span),
                    value: s.value.to_string(),
                    always: true,
                }),
                Some(JSXAttributeValue::ExpressionContainer(c)) => match &c.expression {
                    JSXExpression::EmptyExpression(_) => Classes::Elsewhere,
                    e => e.as_expression().map_or(Classes::Elsewhere, classes_of),
                },
                _ => Classes::Elsewhere,
            };
        }
        // `{...props}` may bring its own classes, which an attribute would replace.
        if spread {
            return Classes::Elsewhere;
        }
        let end = opening
            .type_arguments
            .as_ref()
            .map_or_else(|| opening.name.span().end, |t| t.span.end);
        Classes::None(end as usize)
    }

    fn text(&self, element: &JSXElement) -> Option<Text> {
        let mut found = None;
        for child in &element.children {
            let text = match child {
                JSXChild::Text(t) => {
                    let raw = &self.source[range(t.span)];
                    let inner = raw.trim();
                    if inner.is_empty() {
                        continue;
                    }
                    let start = t.span.start as usize + (raw.len() - raw.trim_start().len());
                    // As the page shows it: its lines joined, its entities read.
                    let lines: Vec<&str> = t
                        .value
                        .trim()
                        .lines()
                        .map(str::trim)
                        .filter(|l| !l.is_empty())
                        .collect();
                    Text {
                        at: start..start + inner.len(),
                        value: lines.join(" "),
                    }
                }
                JSXChild::ExpressionContainer(c) => match &c.expression {
                    JSXExpression::StringLiteral(s) => Text {
                        at: range(c.span),
                        value: s.value.to_string(),
                    },
                    JSXExpression::EmptyExpression(_) => continue,
                    _ => return None,
                },
                _ => return None,
            };
            if found.replace(text).is_some() {
                return None;
            }
        }
        found
    }

    fn within(&mut self, name: Option<String>, go: impl FnOnce(&mut Self)) {
        let named = name.filter(|n| capital(n));
        let pushed = named.is_some();
        self.components.extend(named);
        go(self);
        if pushed {
            self.components.pop();
        }
    }
}

impl<'a> Visit<'a> for Finder<'_> {
    fn visit_function(&mut self, f: &Function<'a>, flags: oxc_syntax::scope::ScopeFlags) {
        let name = f.id.as_ref().map(|i| i.name.to_string());
        self.within(name, |me| walk::walk_function(me, f, flags));
    }

    fn visit_arrow_function_expression(&mut self, f: &ArrowFunctionExpression<'a>) {
        walk::walk_arrow_function_expression(self, f);
    }

    fn visit_variable_declarator(&mut self, d: &VariableDeclarator<'a>) {
        let name = match &d.id {
            BindingPattern::BindingIdentifier(i) => Some(i.name.to_string()),
            _ => None,
        };
        self.within(name, |me| walk::walk_variable_declarator(me, d));
    }

    fn visit_jsx_element(&mut self, element: &JSXElement<'a>) {
        let start = element.span.start as usize;
        let site = Site {
            name: name_of(&element.opening_element.name),
            start,
            line: self.source[..start].bytes().filter(|b| *b == b'\n').count() + 1,
            classes: self.classes(element),
            text: self.text(element),
            component: self.components.last().cloned(),
            parent: self.parents.last().copied(),
        };
        self.parents.push(self.sites.len());
        self.sites.push(site);
        walk::walk_jsx_element(self, element);
        self.parents.pop();
    }
}

/// The elements of a file, in its order; none when it does not parse.
pub fn sites(source: &str, file: &Path) -> Vec<Site> {
    let Ok(kind) = SourceType::from_path(file) else {
        return Vec::new();
    };
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, kind.with_jsx(true)).parse();
    if parsed.panicked {
        return Vec::new();
    }
    let mut finder = Finder {
        source,
        sites: Vec::new(),
        parents: Vec::new(),
        components: Vec::new(),
    };
    finder.visit_program(&parsed.program);
    finder.sites
}

/// A text of a file of translations: its key (`home.nextMatch`), and where its string is, quotes included.
#[derive(Debug, Clone, PartialEq)]
pub struct Phrase {
    pub key: String,
    pub value: String,
    pub at: Range<usize>,
}

#[derive(Default)]
struct Phrases {
    path: Vec<String>,
    found: Vec<Phrase>,
}

impl<'a> Visit<'a> for Phrases {
    fn visit_object_property(&mut self, p: &ObjectProperty<'a>) {
        let Some(name) = p.key.static_name() else { return };
        self.path.push(name.to_string());
        if let Expression::StringLiteral(s) = &p.value {
            self.found.push(Phrase {
                key: self.path.join("."),
                value: s.value.to_string(),
                at: range(s.span),
            });
        } else {
            walk::walk_object_property(self, p);
        }
        self.path.pop();
    }
}

/// The texts of a file of translations, a TypeScript object's or a JSON's.
pub fn phrases(source: &str, file: &Path) -> Vec<Phrase> {
    let json = file.extension().is_some_and(|e| e == "json");
    let allocator = Allocator::default();
    // A JSON object is a JavaScript one, once it is an expression.
    let script = if json { format!("({source})") } else { source.to_owned() };
    let parsed = Parser::new(&allocator, &script, SourceType::ts()).parse();
    if parsed.panicked {
        return Vec::new();
    }
    let mut phrases = Phrases::default();
    phrases.visit_program(&parsed.program);
    let shift = usize::from(json);
    let mut found = phrases.found;
    for p in &mut found {
        p.at = p.at.start - shift..p.at.end - shift;
    }
    found
}

#[derive(Default)]
struct Keys(Vec<String>);

impl<'a> Visit<'a> for Keys {
    fn visit_call_expression(&mut self, call: &CallExpression<'a>) {
        let mut said = Vec::new();
        for a in call.arguments.iter().filter_map(Argument::as_expression) {
            strings(a, true, &mut said);
        }
        self.0.extend(said.into_iter().map(|l| l.value));
        walk::walk_call_expression(self, call);
    }
}

/// The strings a file gives to functions: among them, the keys of its translated texts and what they are under.
pub fn keys(source: &str, file: &Path) -> Vec<String> {
    let allocator = Allocator::default();
    let kind = SourceType::from_path(file).unwrap_or_default().with_jsx(true);
    let parsed = Parser::new(&allocator, source, kind).parse();
    let mut keys = Keys::default();
    if !parsed.panicked {
        keys.visit_program(&parsed.program);
    }
    keys.0
}

/// The source with a text of a file of translations changed, in the quotes it had.
pub fn with_phrase(source: &str, at: Range<usize>, text: &str) -> String {
    let quote = source[at.start..].chars().next().unwrap_or('"');
    let mut new = String::from(quote);
    for c in text.trim().chars() {
        match c {
            '\n' => new.push_str("\\n"),
            c if c == quote || c == '\\' => new.extend(['\\', c]),
            c => new.push(c),
        }
    }
    new.push(quote);
    let mut out = source.to_owned();
    out.replace_range(at, &new);
    out
}

/// An element as its page has it.
#[derive(Debug, Clone, Deserialize)]
pub struct Seen {
    pub tag: String,
    pub classes: Vec<String>,
}

/// The element picked in a page.
#[derive(Debug, Clone, Deserialize)]
pub struct Picked {
    /// The element, then the ones it is in, outwards.
    pub trail: Vec<Seen>,
    /// The component it is of and the ones that render it, nearest first.
    pub names: Vec<String>,
    /// Its whole text, when it has only text in it.
    pub text: Option<String>,
    /// How many of `names`, the nearest first, it is the outermost element of: classes written on a use of those
    /// reach it.
    #[serde(default)]
    pub root: usize,
}

/// How well what is always written in `site` fits `seen`: `None` when it cannot be it, else the share of the page's
/// classes it accounts for.
fn fit(site: &Site, seen: &Seen) -> Option<f64> {
    let written = site.classes.always();
    if written.is_empty() {
        return Some(0.0);
    }
    let found = written.iter().filter(|w| seen.classes.contains(w)).count();
    // A call may merge: what it was given later takes the place of what it says.
    let enough = match site.classes {
        Classes::Call(..) => found * 10 >= written.len() * 6,
        _ => found == written.len(),
    };
    enough.then(|| found as f64 / seen.classes.len().max(1) as f64)
}

/// How well an element of the code fits the one picked.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Score {
    pub value: f64,
    /// Something but its classes says so too: its component, its text or what it is in. Two elements of a project may
    /// well have the same classes.
    pub told: bool,
    /// Its classes are all the picked one's, several of them.
    pub same: bool,
}

/// How well the `i`th element of a file fits what was picked; `None` when it cannot be it.
pub fn score(sites: &[Site], i: usize, picked: &Picked) -> Option<Score> {
    let site = &sites[i];
    let seen = picked.trail.first()?;
    let named = |name: &str| {
        picked
            .names
            .iter()
            .any(|n| n == name.rsplit('.').next().unwrap_or(name))
    };
    if site.host() && site.name != seen.tag {
        return None;
    }
    // A component is picked through its element: only one whose classes go to that element can be told.
    let image = seen.tag == "img" && site.name == "Image";
    if !site.host() && !image && (site.classes.always().is_empty() || !named(&site.name)) {
        return None;
    }
    let share = fit(site, seen)?;
    let mut score = share * 10.0 + if site.host() { 3.0 } else { 0.0 };
    let inside = site.component.as_deref().is_some_and(named);
    if inside {
        score += 3.0;
    }
    let text = match (&site.text, &picked.text) {
        (Some(a), Some(b)) => a.value == *b,
        _ => false,
    };
    if text {
        score += 4.0;
    }
    // With nothing in common, any element of that tag would do.
    if share == 0.0 && !(text || (inside && seen.classes.is_empty())) {
        return None;
    }
    let (near, within) = around(sites, site, picked);
    Some(Score {
        value: score + near,
        told: inside || text || within,
        same: share > 0.99 && seen.classes.len() >= 3,
    })
}

/// What the elements around `site` add to its score, each found further out in the page than the one before, and
/// whether one was.
fn around(sites: &[Site], site: &Site, picked: &Picked) -> (f64, bool) {
    let mut score = 0.0;
    let mut from = 1;
    let mut parent = site.parent;
    let mut within = false;
    while let Some(p) = parent {
        let around = &sites[p];
        parent = around.parent;
        if around.classes.always().is_empty() {
            continue;
        }
        let place =
            picked.trail.iter().skip(from).position(|s| {
                (!around.host() || around.name == s.tag) && fit(around, s).is_some_and(|share| share > 0.0)
            });
        match place {
            Some(n) => {
                score += 2.0;
                within = true;
                from += n + 1;
            }
            None if around.host() && from < picked.trail.len() => score -= 2.0,
            None => {}
        }
    }
    (score, within)
}

/// How well the `i`th element of a file fits the picked one as a use of `component` written in `owner`
/// (`<Button>` in `Hero`), whose own classes are put together elsewhere: classes written on this use go to the element
/// (the component passes them on). `None` when it cannot be it.
pub fn instance_score(sites: &[Site], i: usize, picked: &Picked, component: &str, owner: &str) -> Option<f64> {
    let site = &sites[i];
    let seen = picked.trail.first()?;
    let name = site.name.rsplit('.').next().unwrap_or(&site.name);
    if name != component || site.component.as_deref() != Some(owner) || site.classes == Classes::Elsewhere {
        return None;
    }
    let written = site.classes.always();
    if !written.iter().all(|w| seen.classes.contains(w)) {
        return None;
    }
    let text = match (&site.text, &picked.text) {
        (Some(a), Some(b)) => a.value == *b,
        _ => false,
    };
    let share = written.len() as f64 / seen.classes.len().max(1) as f64;
    Some(share * 10.0 + if text { 4.0 } else { 0.0 } + around(sites, site, picked).0)
}

/// The classes to take from an element and to give it.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ClassEdit {
    pub remove: Vec<String>,
    pub add: Vec<String>,
}

/// The source with `site`'s classes changed. What is added takes the place of the first class it removes, else goes
/// last in what the element always has.
pub fn with_classes(source: &str, site: &Site, edit: &ClassEdit) -> Result<String> {
    let mut adds: Vec<&str> = edit.add.iter().map(String::as_str).collect();
    let fits = |c: &&str| !c.is_empty() && !c.contains(|c: char| c.is_whitespace() || "\"'`\\{}<>$".contains(c));
    if !adds.iter().all(fits) {
        return Err("That is not a class.".into());
    }
    let already = site.classes.always();
    adds.retain(|a| !already.iter().any(|w| w == a) || edit.remove.iter().any(|r| r == a));
    let mut changes: Vec<(Range<usize>, String)> = Vec::new();
    for l in site.classes.literals().iter().filter(|l| l.always) {
        let mut out = String::new();
        let mut rest = &source[l.at.clone()];
        let mut changed = false;
        while !rest.is_empty() {
            let space = rest.len() - rest.trim_start().len();
            let (gap, tail) = rest.split_at(space);
            let end = tail.find(char::is_whitespace).unwrap_or(tail.len());
            let (word, next) = tail.split_at(end);
            rest = next;
            if !edit.remove.iter().any(|r| r == word) || word.is_empty() {
                out.push_str(gap);
                out.push_str(word);
                continue;
            }
            changed = true;
            if !adds.is_empty() {
                out.push_str(gap);
                out.push_str(&std::mem::take(&mut adds).join(" "));
            }
        }
        if changed {
            // What was first is gone with its gap: the list does not start with a space it did not have.
            let kept = if source[l.at.clone()].starts_with(char::is_whitespace) {
                out
            } else {
                out.trim_start().to_owned()
            };
            changes.push((l.at.clone(), kept));
        }
    }
    if !adds.is_empty() {
        let new = adds.join(" ");
        match &site.classes {
            Classes::None(at) => changes.push((*at..*at, format!(" className=\"{new}\""))),
            Classes::Elsewhere => return Err("Its classes come from somewhere else in the code.".into()),
            Classes::One(l) => append(source, l, &new, &mut changes),
            Classes::Call(all, at) => match all.iter().find(|l| l.always) {
                Some(l) => append(source, l, &new, &mut changes),
                None => {
                    let quote = if source.matches('\'').count() > source.matches('"').count() {
                        '\''
                    } else {
                        '"'
                    };
                    changes.push((*at..*at, format!(", {quote}{new}{quote}")));
                }
            },
        }
    }
    changes.sort_by_key(|(at, _)| at.start);
    let mut out = source.to_owned();
    for (at, text) in changes.into_iter().rev() {
        out.replace_range(at, &text);
    }
    Ok(out)
}

/// Adds classes at the end of a literal, over what another change already made of it.
fn append(source: &str, l: &Literal, new: &str, changes: &mut Vec<(Range<usize>, String)>) {
    let add = |text: &str| {
        let end = text.trim_end();
        let tail = &text[end.len()..];
        let space = if end.is_empty() { "" } else { " " };
        format!("{end}{space}{new}{tail}")
    };
    match changes.iter_mut().find(|(at, _)| *at == l.at) {
        Some((_, text)) => *text = add(text),
        None => changes.push((l.at.clone(), add(&source[l.at.clone()]))),
    }
}

/// The source with `site`'s text changed.
pub fn with_text(source: &str, site: &Site, text: &str) -> Result<String> {
    let Some(old) = &site.text else {
        return Err("Its text comes from somewhere else in the code.".into());
    };
    let text = text.trim();
    let mut out = source.to_owned();
    let plain = !text.is_empty() && !text.contains(['{', '}', '<', '>', '&', '\n']);
    let new = if plain {
        text.to_owned()
    } else {
        let escaped = text.replace('\\', "\\\\").replace('\'', "\\'").replace('\n', "\\n");
        format!("{{'{escaped}'}}")
    };
    out.replace_range(old.at.clone(), &new);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CARD: &str = r#"import { cn } from '@/lib/utils';

export function Card({ title, className, active }: Props) {
  return (
    <section className={cn('flex flex-col p-4', active && 'bg-surface', className)}>
      <h2 className="text-lg font-bold md:text-2xl">Upcoming matches</h2>
      <p>{title}</p>
      <a href="/all">See all</a>
      <Button className="mt-2" size="sm">Follow</Button>
      <div className={styles.grid} />
      <i {...rest} />
    </section>
  );
}

const Hero = () => <h2 className="text-lg font-bold">Hello</h2>;
"#;

    fn parsed() -> Vec<Site> {
        sites(CARD, Path::new("card.tsx"))
    }

    fn seen(tag: &str, classes: &str) -> Seen {
        Seen {
            tag: tag.into(),
            classes: words(classes).map(str::to_owned).collect(),
        }
    }

    fn edit(remove: &str, add: &str) -> ClassEdit {
        ClassEdit {
            remove: words(remove).map(str::to_owned).collect(),
            add: words(add).map(str::to_owned).collect(),
        }
    }

    /// The only line that differs, after the change.
    fn line(new: &str) -> String {
        let changed: Vec<&str> = new
            .lines()
            .zip(CARD.lines())
            .filter(|(a, b)| a != b)
            .map(|(a, _)| a)
            .collect();
        assert_eq!(changed.len(), 1, "{changed:?}");
        assert_eq!(new.lines().count(), CARD.lines().count());
        changed[0].trim().to_owned()
    }

    #[test]
    fn a_file_s_elements_with_their_classes_text_and_component() {
        let all = parsed();
        let names: Vec<&str> = all.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["section", "h2", "p", "a", "Button", "div", "i", "h2"]);
        assert_eq!(all[0].classes.always(), ["flex", "flex-col", "p-4"]);
        assert_eq!((all[1].line, all[1].parent), (6, Some(0)));
        assert_eq!(all[1].text.as_ref().unwrap().value, "Upcoming matches");
        assert_eq!(all[2].text, None);
        assert!(matches!(all[3].classes, Classes::None(_)));
        assert_eq!(all[5].classes, Classes::Elsewhere);
        assert_eq!(all[6].classes, Classes::Elsewhere, "a spread may bring its own");
        assert_eq!(all[7].component.as_deref(), Some("Hero"));
        assert_eq!(all[0].component.as_deref(), Some("Card"));
    }

    #[test]
    fn the_element_picked_is_told_from_its_classes_component_text_and_place() {
        let all = parsed();
        let best = |picked: &Picked| {
            let mut found: Vec<(usize, f64)> = (0..all.len())
                .filter_map(|i| Some((i, score(&all, i, picked)?.value)))
                .collect();
            found.sort_by(|a, b| b.1.total_cmp(&a.1));
            found.first().map(|f| f.0)
        };
        let picked = |trail: Vec<Seen>, names: &[&str], text: Option<&str>| Picked {
            trail,
            names: names.iter().map(|s| (*s).to_owned()).collect(),
            text: text.map(Into::into),
            root: 0,
        };
        let section = || seen("section", "flex flex-col p-2 bg-surface");
        let h2 = seen("h2", "text-lg font-bold md:text-2xl");
        assert_eq!(
            best(&picked(vec![h2, section()], &["Card"], Some("Upcoming matches"))),
            Some(1)
        );
        let hero = seen("h2", "text-lg font-bold");
        assert_eq!(best(&picked(vec![hero], &["Hero"], Some("Hello"))), Some(7));
        // `p-4` was merged away by the caller's `p-2`: still the same section.
        assert_eq!(best(&picked(vec![section()], &["Card"], None)), Some(0));
        // A component is told by the classes it is given.
        let button = seen("button", "inline-flex rounded mt-2");
        assert_eq!(
            best(&picked(vec![button, section()], &["Button", "Card"], Some("Follow"))),
            Some(4)
        );
        // No class: its text tells.
        assert_eq!(
            best(&picked(vec![seen("a", ""), section()], &["Card"], Some("See all"))),
            Some(3)
        );
        assert_eq!(best(&picked(vec![seen("h2", "text-sm")], &["Other"], None)), None);
    }

    #[test]
    fn a_use_of_a_component_is_found_by_what_it_is_written_in() {
        let all = parsed();
        let picked = Picked {
            trail: vec![
                seen("button", "inline-flex h-9 px-4 mt-2"),
                seen("section", "flex flex-col p-4"),
            ],
            names: vec!["Button".into(), "Card".into()],
            text: Some("Follow".into()),
            root: 1,
        };
        let found: Vec<usize> = (0..all.len())
            .filter(|&i| instance_score(&all, i, &picked, "Button", "Card").is_some())
            .collect();
        assert_eq!(found, [4]);
        assert!(instance_score(&all, 4, &picked, "Button", "Hero").is_none());
        let other = Picked {
            trail: vec![seen("button", "inline-flex h-9")],
            ..picked
        };
        assert!(
            instance_score(&all, 4, &other, "Button", "Card").is_none(),
            "mt-2 is not on it"
        );
    }

    #[test]
    fn classes_change_in_place() {
        let all = parsed();
        let to = |i: usize, e: &ClassEdit| line(&with_classes(CARD, &all[i], e).unwrap());
        assert_eq!(
            to(1, &edit("text-lg", "text-xl")),
            r#"<h2 className="text-xl font-bold md:text-2xl">Upcoming matches</h2>"#
        );
        assert_eq!(
            to(1, &edit("", "max-md:text-center")),
            r#"<h2 className="text-lg font-bold md:text-2xl max-md:text-center">Upcoming matches</h2>"#
        );
        assert_eq!(
            to(1, &edit("text-lg md:text-2xl", "")),
            r#"<h2 className="font-bold">Upcoming matches</h2>"#
        );
        assert_eq!(
            to(0, &edit("p-4", "p-6")),
            "<section className={cn('flex flex-col p-6', active && 'bg-surface', className)}>"
        );
        assert_eq!(to(3, &edit("", "p-2")), r#"<a className="p-2" href="/all">See all</a>"#);
        assert!(with_classes(CARD, &all[5], &edit("", "p-2")).is_err());
        assert!(with_classes(CARD, &all[1], &edit("", "\"><script")).is_err());
    }

    #[test]
    fn a_call_without_a_string_gets_one() {
        let source = "export const Box = ({ className }) => <b className={cn(base, className)} />;";
        let all = sites(source, Path::new("box.tsx"));
        let new = with_classes(source, &all[0], &edit("", "p-2")).unwrap();
        assert_eq!(
            new,
            "export const Box = ({ className }) => <b className={cn(base, \"p-2\", className)} />;"
        );
        let variants = "const B = () => <b className={buttonVariants({ size: 'sm' })} />;";
        assert_eq!(sites(variants, Path::new("b.tsx"))[0].classes, Classes::Elsewhere);
    }

    #[test]
    fn text_changes_in_place_and_is_quoted_when_jsx_would_read_it() {
        let all = parsed();
        let to = |i: usize, t: &str| line(&with_text(CARD, &all[i], t).unwrap());
        assert_eq!(to(3, "View all"), r#"<a href="/all">View all</a>"#);
        assert_eq!(to(3, "It's {all} \\"), r#"<a href="/all">{'It\'s {all} \\'}</a>"#);
        assert!(with_text(CARD, &all[2], "x").is_err());
    }

    #[test]
    fn a_file_of_translations_is_read_by_its_keys() {
        let ts = "export const FR: T = { home: { next: 'L\\'équipe', more: `x` }, 'a-b': \"B\" } as const;";
        let found = phrases(ts, Path::new("fr.ts"));
        let said: Vec<(&str, &str)> = found.iter().map(|p| (p.key.as_str(), p.value.as_str())).collect();
        assert_eq!(said, [("home.next", "L'équipe"), ("a-b", "B")]);
        let new = with_phrase(ts, found[0].at.clone(), "L'heure \"é\"");
        assert_eq!(new, ts.replace("L\\'équipe", "L\\'heure \"é\""));
        let json = "{ \"home\": { \"next\": \"é\" } }";
        let one = phrases(json, Path::new("fr.json")).remove(0);
        assert_eq!((one.key.as_str(), &json[one.at.clone()]), ("home.next", "\"é\""));
        let used = keys(
            "const t = useT('home'); export const A = () => <p>{t(b ? 'next' : 'more')}</p>;",
            Path::new("a.tsx"),
        );
        assert_eq!(used, ["home", "next", "more"]);
    }

    #[test]
    fn a_broken_file_has_none() {
        assert!(sites("export const = <div", Path::new("x.tsx")).is_empty());
        assert!(sites("body { }", Path::new("x.css")).is_empty());
    }
}
