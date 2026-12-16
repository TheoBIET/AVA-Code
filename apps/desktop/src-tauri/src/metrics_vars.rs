//! A page's variables, Grafana's dashboard variables: custom lists, constants, text boxes, intervals and queries run
//! on a source, single or multi-valued, with an All option. They are kept in the page's YAML (their current values
//! as its defaults); the page's pickers change them, and the queries that use them are read again. Here they are put
//! into a query's text as Grafana does: `$var`, `${var}`, `${var:format}` and `[[var]]`, each value formatted for
//! the language it lands in (quoted SQL strings, a regex alternation for PromQL…). A value is put in once: what it
//! holds is never read as a variable in turn.

use serde::{Deserialize, Serialize};

/// The value All stands for in a variable's current values.
pub const ALL: &str = "$__all";
const MAX_VARIABLES: usize = 30;
const MAX_OPTIONS: usize = 1_000;

/// One of a variable's choices.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VarOption {
    pub text: String,
    pub value: String,
}

/// A page's variable, as its YAML holds it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Variable {
    pub name: String,
    /// custom, constant, textbox, interval or query.
    #[serde(rename = "type", default = "custom")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// A custom list (`a,b,c` or `Text : value`), a constant's value, a text box's default, an interval's list
    /// (`1m,5m,1h`), or the query a query variable runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    /// A query variable's source: a datasource of the page's map, or a project's source.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub datasource: Option<String>,
    /// Grafana's regex over a query variable's values: the ones that match, its first group as the value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regex: Option<String>,
    #[serde(default)]
    pub multi: bool,
    #[serde(default)]
    pub include_all: bool,
    /// What All stands for (`.*`, `%`); every option's value when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub all_value: Option<String>,
    /// The values picked (`$__all` for All): the page's defaults in its YAML, the pickers' choice when it runs.
    #[serde(default)]
    pub current: Vec<String>,
    /// The choices: a custom or interval list's, or the last ones a query gave.
    #[serde(default)]
    pub options: Vec<VarOption>,
    /// Not shown at the top of the page.
    #[serde(default)]
    pub hide: bool,
}

fn custom() -> String {
    "custom".into()
}

pub const KINDS: [&str; 5] = ["custom", "constant", "textbox", "interval", "query"];

/// The choices a custom list writes (`a, b, Text : value`, commas escaped as `\,`).
pub fn custom_options(query: &str) -> Vec<VarOption> {
    let mut items = Vec::new();
    let mut current = String::new();
    let mut chars = query.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&',') => {
                current.push(',');
                chars.next();
            }
            ',' => items.push(std::mem::take(&mut current)),
            _ => current.push(c),
        }
    }
    items.push(current);
    items
        .into_iter()
        .map(|item| item.trim().to_owned())
        .filter(|item| !item.is_empty())
        .map(|item| match item.split_once(" : ") {
            Some((text, value)) => VarOption {
                text: text.trim().to_owned(),
                value: value.trim().to_owned(),
            },
            None => VarOption {
                text: item.clone(),
                value: item,
            },
        })
        .collect()
}

/// A page's variables, checked: names a query can say, a known type, a few, their lists filled.
pub fn clean(variables: &mut [Variable]) -> Result<(), String> {
    if variables.len() > MAX_VARIABLES {
        return Err(format!("A page has {MAX_VARIABLES} variables at most."));
    }
    let mut seen = Vec::new();
    for v in variables.iter_mut() {
        v.name = v.name.trim().trim_start_matches('$').to_owned();
        let fine = v
            .name
            .as_bytes()
            .first()
            .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
            && v.name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            && !v.name.starts_with("__");
        if !fine {
            return Err(format!(
                "“{}” is not a variable's name: letters, digits and _, not starting with __.",
                v.name
            ));
        }
        if seen.contains(&v.name) {
            return Err(format!("Two variables are called {}.", v.name));
        }
        seen.push(v.name.clone());
        v.kind = v.kind.trim().to_lowercase();
        if !KINDS.contains(&v.kind.as_str()) {
            return Err(format!(
                "${}'s type is one of {}, not “{}”.",
                v.name,
                KINDS.join(", "),
                v.kind
            ));
        }
        v.label = v.label.take().map(|l| l.trim().to_owned()).filter(|l| !l.is_empty());
        v.query = v.query.take().filter(|q| !q.trim().is_empty());
        v.datasource = v.datasource.take().filter(|d| !d.trim().is_empty());
        v.regex = v.regex.take().filter(|r| !r.trim().is_empty());
        if v.kind == "custom" || v.kind == "interval" {
            v.options = custom_options(v.query.as_deref().unwrap_or_default());
        }
        if v.kind != "query" {
            v.datasource = None;
            v.regex = None;
        }
        if matches!(v.kind.as_str(), "constant" | "textbox" | "interval") {
            v.multi = false;
            v.include_all = false;
        }
        if !v.include_all {
            v.all_value = None;
        }
        v.options.truncate(MAX_OPTIONS);
        v.current.retain(|c| v.include_all || c != ALL);
        if !v.multi && v.current.len() > 1 {
            v.current.truncate(1);
        }
    }
    Ok(())
}

/// The values a variable stands for now: its current ones, its constant's, All's.
fn values_of(var: &Variable) -> Values {
    if var.kind == "constant" {
        return Values::Some(vec![var.query.clone().unwrap_or_default()]);
    }
    let current: Vec<String> = if var.current.is_empty() {
        match var.kind.as_str() {
            "textbox" => vec![var.query.clone().unwrap_or_default()],
            _ => var.options.first().map(|o| o.value.clone()).into_iter().collect(),
        }
    } else {
        var.current.clone()
    };
    if current.iter().any(|c| c == ALL) {
        if let Some(all) = &var.all_value {
            return Values::Raw(all.clone());
        }
        return Values::Some(
            var.options
                .iter()
                .map(|o| o.value.clone())
                .filter(|v| v != ALL)
                .collect(),
        );
    }
    Values::Some(current)
}

enum Values {
    /// All's own value, put in as it is.
    Raw(String),
    Some(Vec<String>),
}

/// The language a query is written in: it decides how a variable's values are written when the query says no format.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dialect {
    /// SQL: several values as quoted strings, `'a','b'`; one as it is, its quotes doubled.
    Sql,
    /// PromQL: several values as a regex alternation, `(a|b)`; one as it is.
    Prom,
    /// Anything else: several as a glob, `{a,b}`.
    Other,
}

/// The dialect of a Grafana data source's type.
pub fn dialect_of(ds_type: Option<&str>) -> Dialect {
    match ds_type.unwrap_or_default() {
        t if crate::grafana::speaks_sql(t) => Dialect::Sql,
        t if t.is_empty() || crate::grafana::speaks_promql(t) => Dialect::Prom,
        _ => Dialect::Other,
    }
}

/// Escapes what a regex reads as its own.
pub fn regex_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        if "\\^$.|?*+()[]{}/".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn sql_string(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn percent_encode(value: &str) -> String {
    let mut out = String::new();
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// A variable's values written in `format` (Grafana's `${var:format}`), or as the dialect writes them.
fn format_values(var: &Variable, values: &[String], format: Option<&str>, dialect: Dialect) -> String {
    let several = var.multi || var.include_all || values.len() > 1;
    let join = |sep: &str, each: &dyn Fn(&str) -> String| values.iter().map(|v| each(v)).collect::<Vec<_>>().join(sep);
    match format.map(str::trim) {
        Some("sqlstring") => join(",", &sql_string),
        Some("csv" | "raw") => join(",", &|v| v.to_owned()),
        Some("pipe") => join("|", &|v| v.to_owned()),
        Some("regex") => {
            if values.len() == 1 {
                regex_escape(&values[0])
            } else {
                format!("({})", join("|", &regex_escape))
            }
        }
        Some("singlequote") => join(",", &|v| format!("'{}'", v.replace('\'', "\\'"))),
        Some("doublequote") => join(",", &|v| format!("\"{}\"", v.replace('"', "\\\""))),
        Some("json") => {
            if several {
                serde_json::to_string(values).unwrap_or_default()
            } else {
                serde_json::to_string(&values.first().cloned().unwrap_or_default()).unwrap_or_default()
            }
        }
        Some("glob") => {
            if values.len() == 1 {
                values[0].clone()
            } else {
                format!("{{{}}}", join(",", &|v| v.to_owned()))
            }
        }
        Some("lucene") => {
            if values.len() == 1 {
                format!("\"{}\"", values[0].replace('"', "\\\""))
            } else {
                format!("({})", join(" OR ", &|v| format!("\"{}\"", v.replace('"', "\\\""))))
            }
        }
        Some("percentencode") => join(",", &percent_encode),
        Some("queryparam") => join("&", &|v| format!("var-{}={}", var.name, percent_encode(v))),
        Some("text") => join(" + ", &|v| {
            var.options
                .iter()
                .find(|o| o.value == v)
                .map_or_else(|| v.to_owned(), |o| o.text.clone())
        }),
        // One value goes in as it is; in SQL, its quotes doubled (as Grafana's SQL data sources do), so a value
        // typed between quotes (`'$env'`) stays one string.
        _ if !several => {
            let value = values.first().cloned().unwrap_or_default();
            if dialect == Dialect::Sql {
                value.replace('\'', "''")
            } else {
                value
            }
        }
        _ => match dialect {
            Dialect::Sql => join(",", &sql_string),
            Dialect::Prom => format!("({})", join("|", &regex_escape)),
            Dialect::Other => format!("{{{}}}", join(",", &|v| v.to_owned())),
        },
    }
}

/// The text with the page's variables put in; Grafana's own (`$__interval`…) and unknown ones left as written.
pub fn interpolate(text: &str, variables: &[Variable], dialect: Dialect, step: u64) -> String {
    crate::grafana::replace_variables(text, |name, format| {
        let var = variables.iter().find(|v| v.name == name)?;
        let value = match values_of(var) {
            Values::Raw(all) => all,
            Values::Some(values) => {
                // An interval on auto: the window's own step.
                let values: Vec<String> = values
                    .into_iter()
                    .map(|v| {
                        if v.starts_with("$__auto") {
                            crate::metrics::format_duration(step.max(1))
                        } else {
                            v
                        }
                    })
                    .collect();
                format_values(var, &values, format, dialect)
            }
        };
        Some(value)
    })
}

/// A query variable's options from the values a query gave: deduplicated, filtered and captured by its regex
/// (`/pattern/`, its first group the value, or its `text` and `value` named groups).
pub fn options_from(values: Vec<(String, String)>, regex: Option<&str>) -> Result<Vec<VarOption>, String> {
    let re = match regex.map(str::trim).filter(|r| !r.is_empty()) {
        Some(r) => {
            let body = r
                .strip_prefix('/')
                .map_or(r, |rest| rest.rsplit_once('/').map_or(rest, |(body, _flags)| body));
            Some(regex::Regex::new(body).map_err(|e| format!("The variable's regex can't be read: {e}"))?)
        }
        None => None,
    };
    let mut out: Vec<VarOption> = Vec::new();
    for (text, value) in values {
        let (text, value) = match &re {
            None => (text, value),
            Some(re) => {
                let Some(caps) = re.captures(&value) else {
                    continue;
                };
                let named = |n: &str| caps.name(n).map(|m| m.as_str().to_owned());
                let value_part = named("value")
                    .or_else(|| caps.get(1).map(|m| m.as_str().to_owned()))
                    .unwrap_or_else(|| value.clone());
                let text_part = named("text").unwrap_or_else(|| {
                    if text == value {
                        value_part.clone()
                    } else {
                        text.clone()
                    }
                });
                (text_part, value_part)
            }
        };
        if !out.iter().any(|o| o.value == value) {
            out.push(VarOption { text, value });
        }
        if out.len() >= MAX_OPTIONS {
            break;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn var(name: &str, kind: &str, current: &[&str]) -> Variable {
        Variable {
            name: name.into(),
            kind: kind.into(),
            current: current.iter().map(|c| (*c).to_owned()).collect(),
            ..Variable::default()
        }
    }

    fn collection() -> Variable {
        Variable {
            multi: true,
            include_all: true,
            options: ["S2_MSIL1C", "S1_GRD", "LANDSAT_C2L2"]
                .iter()
                .map(|v| VarOption {
                    text: (*v).into(),
                    value: (*v).into(),
                })
                .collect(),
            ..var("collection", "query", &["S2_MSIL1C", "S1_GRD"])
        }
    }

    #[test]
    fn puts_variables_in_with_their_formats() {
        let vars = vec![
            collection(),
            var("stuck_minutes", "textbox", &["30"]),
            var("env", "custom", &["prod"]),
        ];
        let sql = |t: &str| interpolate(t, &vars, Dialect::Sql, 60);
        assert_eq!(
            sql("WHERE collection IN (${collection:sqlstring})"),
            "WHERE collection IN ('S2_MSIL1C','S1_GRD')"
        );
        // SQL's default for a multi-value variable is the quoted list; a single value goes in as it is.
        assert_eq!(sql("IN ($collection)"), "IN ('S2_MSIL1C','S1_GRD')");
        assert_eq!(
            sql("now() - (${stuck_minutes} || ' minutes')::interval"),
            "now() - (30 || ' minutes')::interval"
        );
        assert_eq!(sql("'$env' [[env]] ${env:raw}"), "'prod' prod prod");
        let prom = |t: &str| interpolate(t, &vars, Dialect::Prom, 60);
        assert_eq!(prom("up{c=~\"$collection\"}"), "up{c=~\"(S2_MSIL1C|S1_GRD)\"}");
        assert_eq!(prom("${collection:csv}"), "S2_MSIL1C,S1_GRD");
        assert_eq!(prom("${collection:pipe}"), "S2_MSIL1C|S1_GRD");
        assert_eq!(prom("${collection:regex}"), "(S2_MSIL1C|S1_GRD)");
        assert_eq!(prom("${collection:singlequote}"), "'S2_MSIL1C','S1_GRD'");
        assert_eq!(prom("${collection:doublequote}"), "\"S2_MSIL1C\",\"S1_GRD\"");
        assert_eq!(prom("${collection:json}"), "[\"S2_MSIL1C\",\"S1_GRD\"]");
        assert_eq!(prom("${collection:glob}"), "{S2_MSIL1C,S1_GRD}");
        assert_eq!(
            prom("${collection:queryparam}"),
            "var-collection=S2_MSIL1C&var-collection=S1_GRD"
        );
        // Grafana's own and unknown variables stay as written.
        assert_eq!(
            sql("$__timeFilter(t) AND $unknown AND ${__interval}"),
            "$__timeFilter(t) AND $unknown AND ${__interval}"
        );
    }

    #[test]
    fn sqlstring_is_safe_against_injection() {
        let vars = vec![Variable {
            multi: true,
            ..var("name", "custom", &["O'Brien", "x'); DROP TABLE job; --", "a\\'b"])
        }];
        let out = interpolate("WHERE name IN (${name:sqlstring})", &vars, Dialect::Sql, 60);
        assert_eq!(out, "WHERE name IN ('O''Brien','x''); DROP TABLE job; --','a\\''b')");
        // Each value stays one string literal: the quotes balance, and nothing ends one early.
        let inside = out.trim_start_matches("WHERE name IN (").trim_end_matches(')');
        assert_eq!(inside.matches('\'').count() % 2, 0);
        // A single value with no format, typed between quotes, stays one string: its quotes are doubled.
        let vars = vec![var("env", "textbox", &["x' OR '1'='1"])];
        assert_eq!(
            interpolate("WHERE env = '$env'", &vars, Dialect::Sql, 60),
            "WHERE env = 'x'' OR ''1''=''1'"
        );
        assert_eq!(
            interpolate("{env=\"$env\"}", &vars, Dialect::Prom, 60),
            "{env=\"x' OR '1'='1\"}"
        );
        // A value holding a variable is not read again.
        let vars = vec![var("a", "textbox", &["$b"]), var("b", "textbox", &["secret"])];
        assert_eq!(interpolate("$a", &vars, Dialect::Sql, 60), "$b");
    }

    #[test]
    fn all_stands_for_every_option_or_its_own_value() {
        let mut all = collection();
        all.current = vec![ALL.into()];
        let vars = vec![all.clone()];
        assert_eq!(
            interpolate("${collection:sqlstring}", &vars, Dialect::Sql, 60),
            "'S2_MSIL1C','S1_GRD','LANDSAT_C2L2'"
        );
        all.all_value = Some("%".into());
        assert_eq!(interpolate("LIKE '$collection'", &[all], Dialect::Sql, 60), "LIKE '%'");
        // The month picker of the user's dashboard: custom, with an 'all' of its own.
        let month = Variable {
            query: Some("all, 2026-11, 2026-10".into()),
            ..var("month", "custom", &["all"])
        };
        let mut vars = vec![month];
        clean(&mut vars).unwrap();
        assert_eq!(vars[0].options.len(), 3);
        assert_eq!(
            interpolate(
                "WHERE ${month:sqlstring} IN ('all', to_char(d.month, 'YYYY-MM'))",
                &vars,
                Dialect::Sql,
                60
            ),
            "WHERE 'all' IN ('all', to_char(d.month, 'YYYY-MM'))"
        );
    }

    #[test]
    fn constants_intervals_and_defaults() {
        let mut vars = vec![
            Variable {
                query: Some("15".into()),
                ..var("stuck_minutes", "constant", &[])
            },
            Variable {
                query: Some("1m,5m,1h".into()),
                ..var("bucket", "interval", &["$__auto"])
            },
            Variable {
                query: Some("Production : prod, Staging : staging".into()),
                ..var("env", "custom", &[])
            },
        ];
        clean(&mut vars).unwrap();
        assert_eq!(interpolate("$stuck_minutes", &vars, Dialect::Sql, 60), "15");
        assert_eq!(interpolate("$bucket", &vars, Dialect::Sql, 300), "5m");
        assert_eq!(interpolate("$env", &vars, Dialect::Sql, 60), "prod", "the first option");
        assert_eq!(interpolate("${env:text}", &vars, Dialect::Sql, 60), "Production");
        assert!(clean(&mut [var("__x", "custom", &[])]).is_err());
        assert!(clean(&mut [var("x", "adhoc", &[])]).is_err());
    }

    #[test]
    fn reads_custom_lists_and_regexes() {
        assert_eq!(
            custom_options("a, b\\,c , Text : v"),
            vec![
                VarOption {
                    text: "a".into(),
                    value: "a".into()
                },
                VarOption {
                    text: "b,c".into(),
                    value: "b,c".into()
                },
                VarOption {
                    text: "Text".into(),
                    value: "v".into()
                },
            ]
        );
        let values = ["job-api", "job-worker", "other", "job-api"]
            .iter()
            .map(|v| ((*v).to_owned(), (*v).to_owned()))
            .collect();
        let options = options_from(values, Some("/job-(.*)/")).unwrap();
        assert_eq!(
            options.iter().map(|o| o.value.as_str()).collect::<Vec<_>>(),
            ["api", "worker"]
        );
        assert!(options_from(vec![], Some("/(/")).is_err());
    }
}
