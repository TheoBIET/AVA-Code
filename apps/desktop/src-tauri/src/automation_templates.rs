//! Automations to start from: dependency updates, issue triage, flaky tests, stale branches, a daily standup. Each is
//! a Markdown file in `resources/automation-templates/`: a front matter of `key: value` lines (a value that reads as
//! JSON is JSON, otherwise text) with the trigger, the precheck and the run's defaults, then the prompt. The page
//! offers them when a project's automation is made, and fills the dialog with one; nothing ties the automation to its
//! template afterwards.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::automations::Trigger;
use crate::logging::LogErr;
use crate::prechecks::Precheck;
use crate::runs::{Access, Place};

/// The templates, in the order the page lists them.
const FILES: &[(&str, &str)] = &[
    (
        "dependency-updates",
        include_str!("../resources/automation-templates/dependency-updates.md"),
    ),
    (
        "issue-triage",
        include_str!("../resources/automation-templates/issue-triage.md"),
    ),
    (
        "flaky-tests",
        include_str!("../resources/automation-templates/flaky-tests.md"),
    ),
    (
        "stale-branches",
        include_str!("../resources/automation-templates/stale-branches.md"),
    ),
    (
        "daily-standup",
        include_str!("../resources/automation-templates/daily-standup.md"),
    ),
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    pub id: String,
    pub name: String,
    /// One sentence, for the gallery.
    pub summary: String,
    pub trigger: Trigger,
    #[serde(default)]
    pub precheck: Precheck,
    #[serde(default)]
    pub place: Place,
    #[serde(default)]
    pub access: Access,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub timeout_minutes: Option<u32>,
    #[serde(default)]
    pub retries: u32,
    /// Markdown, with `{{placeholders}}`.
    pub prompt: String,
}

/// A template file: its front matter, then its prompt.
pub(crate) fn parse(id: &str, text: &str) -> Result<Template, String> {
    let text = text.replace("\r\n", "\n");
    let rest = text.strip_prefix("---\n").ok_or("no front matter")?;
    let (head, body) = rest.split_once("\n---\n").ok_or("the front matter does not end")?;
    let mut fields = Map::new();
    fields.insert("id".into(), Value::String(id.to_owned()));
    for line in head.lines().filter(|l| !l.trim().is_empty()) {
        let (key, value) = line
            .split_once(':')
            .ok_or_else(|| format!("not a `key: value` line: {line}"))?;
        let value = value.trim();
        let value = serde_json::from_str(value).unwrap_or_else(|_| Value::String(value.to_owned()));
        fields.insert(key.trim().to_owned(), value);
    }
    fields.insert("prompt".into(), Value::String(body.trim().to_owned()));
    serde_json::from_value(Value::Object(fields)).map_err(|e| e.to_string())
}

/// Every template that reads (a broken one is logged and left out).
pub(crate) fn all() -> Vec<Template> {
    FILES
        .iter()
        .filter_map(|(id, text)| match parse(id, text) {
            Ok(template) => Some(template),
            Err(e) => {
                Err::<(), _>(format!("{id}: {e}")).log_err("an automation template does not read");
                None
            }
        })
        .collect()
}

#[tauri::command]
pub fn automation_templates() -> Vec<Template> {
    all()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_template_reads_and_would_save() {
        let templates = all();
        assert_eq!(templates.len(), FILES.len(), "each file reads");
        for template in &templates {
            assert!(
                !template.summary.is_empty() && template.summary.len() <= 140,
                "{}",
                template.id
            );
            assert!(template.prompt.contains("{{project.name}}"), "{}", template.id);
            assert!(
                template.prompt.contains("ava-boards"),
                "{} names the boards",
                template.id
            );
            assert!(!template.prompt.contains("---"), "{}: one front matter", template.id);
            assert!(
                crate::automations::next_after(&template.trigger, chrono::Local::now().naive_local()).is_some(),
                "{} is on a schedule that comes",
                template.id
            );
            // What the dialog sends with it passes the backend's own check.
            let input = crate::automations::AutomationInput::from_template(template, "p");
            assert_eq!(crate::automations::check(&input), Ok(()), "{}", template.id);
            // A precheck mentioned in the prompt has one to fill it.
            if template.prompt.contains("{{precheck}}") {
                assert_ne!(template.precheck, Precheck::None, "{}", template.id);
            }
        }
        let triage = templates.iter().find(|t| t.id == "issue-triage").expect("issue triage");
        assert_eq!(triage.precheck, Precheck::NewIssues);
        assert_eq!(triage.trigger, Trigger::Daily { at: "09:00".into() });
        let deps = templates.iter().find(|t| t.id == "dependency-updates").expect("deps");
        assert_eq!((deps.place, deps.access), (Place::Session, Access::Full));
        assert_eq!(deps.timeout_minutes, Some(60));
    }

    #[test]
    fn reads_front_matter_values_as_json_or_text() {
        let text = "---\nname: Nightly: check\nsummary: Checks.\ntrigger: {\"kind\": \"every\", \"hours\": 6}\nretries: 2\n---\n\nDo {{project.name}}.\n";
        let template = parse("n", text).expect("a template");
        assert_eq!(template.name, "Nightly: check");
        assert_eq!(template.trigger, Trigger::Every { hours: 6 });
        assert_eq!(template.retries, 2);
        assert_eq!(template.precheck, Precheck::None);
        assert_eq!(template.place, Place::Project);
        assert_eq!(template.prompt, "Do {{project.name}}.");
        assert!(parse("n", "name: x").is_err());
        assert!(parse("n", "---\nname: x\n").is_err());
        assert!(parse("n", "---\nname: x\n---\nbody").is_err(), "no summary, no trigger");
    }
}
