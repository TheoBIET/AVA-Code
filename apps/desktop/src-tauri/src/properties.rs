//! A project's own properties, Notion-style: single and multi-selects, each a name and options with a colour, that its
//! tasks and its services take values of. A task also reads its services' values, read-only: the rollup, shown as
//! "Project (via services)". The task's own value says who it is for, the rollup who is impacted. A project that
//! defines none stores none and sees no difference.
//!
//! Values are kept as property id → option ids (`Values`), on the task (`Task::properties`) and on the service
//! (`Service::properties`). A value whose property or option is gone is ignored where it is read (`known`), so a
//! teammate's change to the definitions never breaks a board; changing them here drops those values for good
//! (`apply`). A shared board carries the definitions to the team (`sync.rs`) and the tasks' values with the tasks;
//! services are each member's own, and so are their values.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, State};

use crate::projects::{find, not_found};
use crate::store::{Project, Store};
use crate::tasks::Task;
use crate::workflow::COLOURS;

type Result<T> = std::result::Result<T, String>;

/// Property id → the ids of the options picked, in the options' order. A property without a value has no entry.
pub type Values = BTreeMap<String, Vec<String>>;

/// The most properties a project has, and options a property has.
pub const MAX_PROPERTIES: usize = 64;
pub const MAX_OPTIONS: usize = 200;

/// What values a property takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// One option at most.
    Select,
    /// Any number of options.
    MultiSelect,
}

/// One of a property's options.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    /// What values store. Empty for a new option: one is made.
    #[serde(default)]
    pub id: String,
    pub name: String,
    /// A colour of the theme (`workflow::COLOURS`); none for the muted one.
    #[serde(default)]
    pub colour: Option<String>,
}

/// A property of the project's tasks and services.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Property {
    /// What values are keyed by. Empty for a new property: one is made.
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    #[serde(default)]
    pub options: Vec<Choice>,
}

impl Property {
    fn option(&self, id: &str) -> Option<&Choice> {
        self.options.iter().find(|o| o.id == id)
    }

    /// The option a word names: its id, or its name (case and spacing aside).
    fn option_named(&self, word: &str) -> Option<&Choice> {
        let word = word.trim();
        self.options
            .iter()
            .find(|o| o.id == word)
            .or_else(|| self.options.iter().find(|o| same(&o.name, word)))
    }

    /// The options' ids given, each once, in the options' order: one at most for a single select.
    fn ordered(&self, ids: &[String]) -> Vec<String> {
        let mut out: Vec<String> = self
            .options
            .iter()
            .filter(|o| ids.contains(&o.id))
            .map(|o| o.id.clone())
            .collect();
        if self.kind == Kind::Select {
            out.truncate(1);
        }
        out
    }
}

/// Two names alike: case, spaces, dashes and underscores aside.
fn same(a: &str, b: &str) -> bool {
    let squash = |s: &str| -> String {
        s.chars()
            .filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect()
    };
    a.trim().eq_ignore_ascii_case(b.trim()) || (!squash(a).is_empty() && squash(a) == squash(b))
}

fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..8].to_owned()
}

/// The property a word names: its id, or its name.
pub fn named<'a>(project: &'a Project, word: &str) -> Option<&'a Property> {
    let word = word.trim();
    project
        .properties
        .iter()
        .find(|p| p.id == word)
        .or_else(|| project.properties.iter().find(|p| same(&p.name, word)))
}

/// The values that still mean something: of properties and options the project has, in their order, one at most for
/// a single select. What every reader goes through.
pub fn known(project: &Project, values: &Values) -> Values {
    project
        .properties
        .iter()
        .filter_map(|p| {
            let ids = p.ordered(values.get(&p.id)?);
            (!ids.is_empty()).then(|| (p.id.clone(), ids))
        })
        .collect()
}

/// The values of the task's services, together: each property's options any of them has, read-only on the task.
pub fn rollup(project: &Project, task: &Task) -> Values {
    let mut picked: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for service in project.services.iter().filter(|s| task.service_ids.contains(&s.id)) {
        for (id, options) in &service.properties {
            picked.entry(id.as_str()).or_default().extend(options.iter().cloned());
        }
    }
    project
        .properties
        .iter()
        .filter_map(|p| {
            let options = picked.get(p.id.as_str())?;
            // A rollup lists every option of a single select its services have, not one.
            let ids: Vec<String> = p
                .options
                .iter()
                .filter(|o| options.contains(&o.id))
                .map(|o| o.id.clone())
                .collect();
            (!ids.is_empty()).then(|| (p.id.clone(), ids))
        })
        .collect()
}

/// Values as given by the UI, checked: properties and options the project has, one at most for a single select.
/// Empty lists go; the rest is put in the options' order.
pub fn checked(project: &Project, values: Values) -> Result<Values> {
    let mut out = Values::new();
    for (id, options) in values {
        let property = project
            .properties
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(|| format!("This project has no property “{id}”."))?;
        if let Some(missing) = options.iter().find(|o| property.option(o).is_none()) {
            return Err(format!("{} has no option “{missing}”.", property.name));
        }
        let ordered = property.ordered(&options);
        if property.kind == Kind::Select && options.iter().collect::<std::collections::HashSet<_>>().len() > 1 {
            return Err(format!("{} takes one option.", property.name));
        }
        if !ordered.is_empty() {
            out.insert(id, ordered);
        }
    }
    Ok(out)
}

/// Values given for a task or a service that has `current`: those that changed are `checked`, those that did not are
/// taken as they read (`known`). A value a teammate's change left behind (a property or an option gone, a multi-select
/// made single) never stops an edit of anything else, while a new value must still mean something.
pub fn checked_over(project: &Project, values: Values, current: &Values) -> Result<Values> {
    let (same, changed): (Values, Values) = values
        .into_iter()
        .partition(|(id, options)| current.get(id) == Some(options));
    let mut out = checked(project, changed)?;
    out.extend(known(project, &same));
    Ok(out)
}

/// Values as an agent writes them, over `current`: an object keyed by the property's name or id, each a name (or id)
/// of an option or a list of them; `null`, `""` or `[]` clears it. Properties left out stay.
pub fn from_words(project: &Project, given: &Value, current: &Values) -> Result<Values> {
    let given = given
        .as_object()
        .ok_or("properties is an object: each property's name, its option or options.")?;
    let mut values = known(project, current);
    for (key, value) in given {
        let property = named(project, key).ok_or_else(|| {
            let names: Vec<&str> = project.properties.iter().map(|p| p.name.as_str()).collect();
            if names.is_empty() {
                "This project has no properties.".to_owned()
            } else {
                format!("No property “{key}”. This project's: {}.", names.join(", "))
            }
        })?;
        let words: Vec<String> = match value {
            Value::Null => Vec::new(),
            Value::String(s) => s
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect(),
            Value::Array(list) => list
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect(),
            _ => return Err(format!("{} takes an option's name or a list of them.", property.name)),
        };
        let mut ids = Vec::new();
        for word in &words {
            let option = property.option_named(word).ok_or_else(|| {
                let names: Vec<&str> = property.options.iter().map(|o| o.name.as_str()).collect();
                format!(
                    "{} has no option “{word}”. Its options: {}.",
                    property.name,
                    names.join(", ")
                )
            })?;
            if !ids.contains(&option.id) {
                ids.push(option.id.clone());
            }
        }
        values.insert(property.id.clone(), ids);
    }
    checked(project, values)
}

/// Values of `from`'s properties as `to`'s, matched by the property's and the option's name: what a task copied to
/// another project keeps.
pub fn carried(from: &Project, to: &Project, values: &Values) -> Values {
    let mut out = Values::new();
    for (id, options) in known(from, values) {
        let Some(source) = from.properties.iter().find(|p| p.id == id) else {
            continue;
        };
        let Some(target) = to.properties.iter().find(|p| same(&p.name, &source.name)) else {
            continue;
        };
        let ids: Vec<String> = options
            .iter()
            .filter_map(|o| source.option(o))
            .filter_map(|o| target.option_named(&o.name).map(|t| t.id.clone()))
            .collect();
        let ids = target.ordered(&ids);
        if !ids.is_empty() {
            out.insert(target.id.clone(), ids);
        }
    }
    out
}

/// Values by names, for agents: a single select's option as a string, a multi-select's as a list.
pub fn by_name(project: &Project, values: &Values) -> serde_json::Map<String, Value> {
    let values = known(project, values);
    project
        .properties
        .iter()
        .filter_map(|p| {
            let names: Vec<&str> = values
                .get(&p.id)?
                .iter()
                .filter_map(|id| p.option(id).map(|o| o.name.as_str()))
                .collect();
            let value = match p.kind {
                Kind::Select => json!(names.first()),
                Kind::MultiSelect => json!(names),
            };
            Some((p.name.clone(), value))
        })
        .collect()
}

/// The rollup by names, every property as a list: what the task's services have.
pub fn rollup_by_name(project: &Project, task: &Task) -> serde_json::Map<String, Value> {
    let values = rollup(project, task);
    project
        .properties
        .iter()
        .filter_map(|p| {
            let names: Vec<&str> = values
                .get(&p.id)?
                .iter()
                .filter_map(|id| p.option(id).map(|o| o.name.as_str()))
                .collect();
            Some((p.name.clone(), json!(names)))
        })
        .collect()
}

/// The project's properties for agents: name, id, type, options, and what each service has.
pub fn describe(project: &Project) -> Value {
    let properties: Vec<Value> = project
        .properties
        .iter()
        .map(|p| {
            json!({
                "id": p.id,
                "name": p.name,
                "type": p.kind,
                "options": p.options.iter().map(|o| o.name.as_str()).collect::<Vec<_>>(),
            })
        })
        .collect();
    let services: Vec<Value> = project
        .services
        .iter()
        .filter(|s| !known(project, &s.properties).is_empty())
        .map(|s| json!({ "id": s.id, "name": s.name, "properties": by_name(project, &s.properties) }))
        .collect();
    json!({ "properties": properties, "services": services })
}

/// A property's value in words, for the activity log: `Project: ODP, DAE`; `None` without one.
pub fn in_words(project: &Project, id: &str, values: &Values) -> Option<String> {
    let property = project.properties.iter().find(|p| p.id == id)?;
    let names: Vec<&str> = values
        .get(id)?
        .iter()
        .filter_map(|o| property.option(o).map(|o| o.name.as_str()))
        .collect();
    (!names.is_empty()).then(|| format!("{}: {}", property.name, names.join(", ")))
}

/// Sets the project's properties: names and options checked, ids made for new ones. The values of a property or an
/// option that goes are dropped from its tasks and services.
#[tauri::command]
pub fn set_properties(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    properties: Vec<Property>,
) -> Result<crate::store::Project> {
    store
        .write(|d| {
            let project = find(d, &project_id)?;
            crate::sync::check_writable(project)?;
            crate::sync::check_properties(project)?;
            apply(project, properties)?;
            Ok(project.clone())
        })
        .inspect(|project| {
            let _ = app.emit("project-changed", project);
        })
}

/// Sets a service's values (`checked`): its own, read by its tasks as their rollup.
#[tauri::command]
pub fn set_service_properties(
    store: State<'_, Store>,
    project_id: String,
    service_id: String,
    values: Values,
) -> Result<crate::store::Project> {
    store.write(|d| {
        let project = find(d, &project_id)?;
        let current = project
            .services
            .iter()
            .find(|s| s.id == service_id)
            .ok_or_else(not_found)?
            .properties
            .clone();
        let values = checked_over(project, values, &current)?;
        let service = project
            .services
            .iter_mut()
            .find(|s| s.id == service_id)
            .ok_or_else(not_found)?;
        service.properties = values;
        Ok(project.clone())
    })
}

/// Checks and stores `properties`, and drops the values that no longer mean anything.
pub(crate) fn apply(project: &mut Project, properties: Vec<Property>) -> Result<()> {
    project.properties = clean(properties)?;
    let keep = |values: &Values| known(project, values);
    let tasks: Vec<Values> = project.tasks.iter().map(|t| keep(&t.properties)).collect();
    let services: Vec<Values> = project.services.iter().map(|s| keep(&s.properties)).collect();
    for (task, values) in project.tasks.iter_mut().zip(tasks) {
        task.properties = values;
    }
    for (service, values) in project.services.iter_mut().zip(services) {
        service.properties = values;
    }
    Ok(())
}

/// The properties as kept: names trimmed and unique, ids made for new ones and unique, options likewise within their
/// property, known colours.
pub(crate) fn clean(properties: Vec<Property>) -> Result<Vec<Property>> {
    if properties.len() > MAX_PROPERTIES {
        return Err(format!("A project has {MAX_PROPERTIES} properties at most."));
    }
    let mut out: Vec<Property> = Vec::new();
    for mut property in properties {
        property.name = property.name.trim().to_owned();
        property.id = property.id.trim().to_owned();
        if property.name.is_empty() {
            return Err("A property needs a name.".into());
        }
        if out.iter().any(|p| p.name.eq_ignore_ascii_case(&property.name)) {
            return Err(format!("Two properties are named “{}”.", property.name));
        }
        if property.id.is_empty() {
            property.id = new_id();
        }
        check_id(&property.id)?;
        if out.iter().any(|p| p.id == property.id) {
            return Err(format!("Two properties have the id “{}”.", property.id));
        }
        if property.options.len() > MAX_OPTIONS {
            return Err(format!("A property has {MAX_OPTIONS} options at most."));
        }
        let mut options: Vec<Choice> = Vec::new();
        for mut option in std::mem::take(&mut property.options) {
            option.name = option.name.trim().to_owned();
            option.id = option.id.trim().to_owned();
            if option.name.is_empty() {
                return Err(format!("An option of {} needs a name.", property.name));
            }
            if options.iter().any(|o| o.name.eq_ignore_ascii_case(&option.name)) {
                return Err(format!("{} has two options named “{}”.", property.name, option.name));
            }
            if option.id.is_empty() {
                option.id = new_id();
            }
            check_id(&option.id)?;
            if options.iter().any(|o| o.id == option.id) {
                return Err(format!("{} has two options of the id “{}”.", property.name, option.id));
            }
            option.colour = option
                .colour
                .map(|c| c.trim().to_owned())
                .filter(|c| COLOURS.contains(&c.as_str()));
            options.push(option);
        }
        property.options = options;
        out.push(property);
    }
    Ok(out)
}

fn check_id(id: &str) -> Result<()> {
    if id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        Ok(())
    } else {
        Err(format!("An id is letters, digits, - and _: “{id}”."))
    }
}

/// The properties a shared board's server says, as `apply` would keep them; a list this AVA would refuse counts as
/// none.
pub(crate) fn cleaned(properties: Vec<Property>) -> Vec<Property> {
    clean(properties).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A company's project: a multi-select of who it is for, a tier, two services and two tasks.
    fn project() -> Project {
        let mut p: Project = serde_json::from_str(
            r#"{"id":"p","name":"P","createdAt":1,
                "services":[{"id":"bridge","name":"dpmc-bridge","createdAt":1},{"id":"web","name":"web","createdAt":1}],
                "tasks":[{"id":"a","title":"A","createdAt":1,"serviceIds":["bridge","web"]},
                         {"id":"b","title":"B","createdAt":1}]}"#,
        )
        .unwrap();
        let option = |id: &str, name: &str| Choice {
            id: id.into(),
            name: name.into(),
            colour: None,
        };
        apply(
            &mut p,
            vec![
                Property {
                    id: "project".into(),
                    name: "Project".into(),
                    kind: Kind::MultiSelect,
                    options: vec![
                        option("odp", "ODP"),
                        option("oecp", "OECP"),
                        option("dae", "DAE"),
                        option("eofs", "EOFS"),
                    ],
                },
                Property {
                    id: "tier".into(),
                    name: "Tier".into(),
                    kind: Kind::Select,
                    options: vec![option("t2", "2"), option("t3", "3")],
                },
            ],
        )
        .unwrap();
        p
    }

    fn values(pairs: &[(&str, &[&str])]) -> Values {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), v.iter().map(|s| (*s).to_owned()).collect()))
            .collect()
    }

    #[test]
    fn a_project_without_properties_writes_none() {
        let p: Project = serde_json::from_str(r#"{"id":"p","name":"P","createdAt":1}"#).unwrap();
        let json = serde_json::to_string(&p).unwrap();
        assert!(!json.contains("\"properties\""), "{json}");
    }

    #[test]
    fn new_properties_and_options_get_ids_and_unique_names() {
        let mut p = project();
        let mut properties = p.properties.clone();
        properties.push(Property {
            id: String::new(),
            name: " Team ".into(),
            kind: Kind::Select,
            options: vec![Choice {
                id: String::new(),
                name: "Core".into(),
                colour: Some("hotpink".into()),
            }],
        });
        apply(&mut p, properties.clone()).unwrap();
        let team = &p.properties[2];
        assert_eq!(team.name, "Team");
        assert_eq!(team.id.len(), 8);
        assert_eq!(team.options[0].id.len(), 8);
        assert_eq!(team.options[0].colour, None);
        let mut twice = properties.clone();
        twice[2].name = "project".into();
        assert!(apply(&mut p, twice).is_err());
        let mut options = properties;
        options[1].options[1].name = " 2 ".into();
        assert!(apply(&mut p, options).is_err());
    }

    #[test]
    fn values_are_checked_and_ordered() {
        let p = project();
        let v = checked(&p, values(&[("project", &["dae", "odp", "dae"]), ("tier", &[])])).unwrap();
        assert_eq!(v, values(&[("project", &["odp", "dae"])]));
        assert!(checked(&p, values(&[("tier", &["t2", "t3"])])).is_err());
        assert!(checked(&p, values(&[("tier", &["t9"])])).is_err());
        assert!(checked(&p, values(&[("nope", &["t2"])])).is_err());
    }

    #[test]
    fn a_task_rolls_up_its_services_values() {
        let mut p = project();
        p.services[0].properties = values(&[("project", &["odp", "oecp"]), ("tier", &["t3"])]);
        p.services[1].properties = values(&[("project", &["dae", "odp"]), ("tier", &["t2"])]);
        let a = p.tasks[0].clone();
        assert_eq!(
            rollup(&p, &a),
            values(&[("project", &["odp", "oecp", "dae"]), ("tier", &["t2", "t3"])])
        );
        assert!(rollup(&p, &p.tasks[1]).is_empty());
        let words = rollup_by_name(&p, &a);
        assert_eq!(words["Project"], json!(["ODP", "OECP", "DAE"]));
        assert_eq!(words["Tier"], json!(["2", "3"]));
    }

    #[test]
    fn agents_write_values_by_name() {
        let p = project();
        let current = values(&[("tier", &["t2"])]);
        let v = from_words(&p, &json!({ "project": ["dae", "ODP"] }), &current).unwrap();
        assert_eq!(v, values(&[("project", &["odp", "dae"]), ("tier", &["t2"])]));
        let v = from_words(&p, &json!({ "Tier": "3", "Project": "OECP, EOFS" }), &v).unwrap();
        assert_eq!(v, values(&[("project", &["oecp", "eofs"]), ("tier", &["t3"])]));
        let v = from_words(&p, &json!({ "Tier": null, "Project": [] }), &v).unwrap();
        assert!(v.is_empty());
        assert!(from_words(&p, &json!({ "Tier": ["2", "3"] }), &current).is_err());
        let err = from_words(&p, &json!({ "Tier": "4" }), &current).unwrap_err();
        assert!(err.contains("Its options: 2, 3"), "{err}");
        assert!(from_words(&p, &json!({ "Owner": "me" }), &current).is_err());
        let named = by_name(&p, &values(&[("project", &["odp"]), ("tier", &["t3"])]));
        assert_eq!(named["Project"], json!(["ODP"]));
        assert_eq!(named["Tier"], json!("3"));
    }

    #[test]
    fn tasks_keep_their_values_and_log_them() {
        use crate::tasks::{self, NewTask, TaskFields};
        let mut p = project();
        tasks::create(
            &mut p,
            NewTask {
                title: "Epic".into(),
                properties: values(&[("project", &["dae"])]),
                ..Default::default()
            },
            1,
            tasks::YOU,
        )
        .unwrap();
        let epic = p.tasks.last().unwrap().id.clone();
        // A sub-task given none takes its parent's, as it does its tags.
        tasks::create(
            &mut p,
            NewTask {
                title: "Sub".into(),
                parent_id: Some(epic.clone()),
                ..Default::default()
            },
            1,
            tasks::YOU,
        )
        .unwrap();
        assert_eq!(p.tasks.last().unwrap().properties, values(&[("project", &["dae"])]));
        let mut fields = TaskFields::of(p.tasks.iter().find(|t| t.id == epic).unwrap());
        fields.properties = Some(values(&[("project", &["odp", "dae"]), ("tier", &["t2"])]));
        tasks::update(&mut p, &epic, fields, tasks::AGENT).unwrap();
        // Left out, they stay; an empty map clears them.
        let mut fields = TaskFields::of(p.tasks.iter().find(|t| t.id == epic).unwrap());
        fields.properties = None;
        tasks::update(&mut p, &epic, fields, tasks::YOU).unwrap();
        let task = p.tasks.iter().find(|t| t.id == epic).unwrap();
        assert_eq!(task.properties.len(), 2);
        let mut fields = TaskFields::of(task);
        fields.properties = Some(values(&[("tier", &[])]));
        tasks::update(&mut p, &epic, fields, tasks::YOU).unwrap();
        let task = p.tasks.iter().find(|t| t.id == epic).unwrap();
        assert!(task.properties.is_empty());
        let log: Vec<(Option<&str>, Option<&str>)> = task
            .activity
            .iter()
            .filter(|a| a.action == "property")
            .map(|a| (a.from.as_deref(), a.to.as_deref()))
            .collect();
        assert_eq!(
            log,
            [
                (Some("Project: DAE"), Some("Project: ODP, DAE")),
                (None, Some("Tier: 2")),
                (Some("Project: ODP, DAE"), None),
                (Some("Tier: 2"), None),
            ]
        );
        let mut fields = TaskFields::of(task);
        fields.properties = Some(values(&[("tier", &["t2", "t3"])]));
        assert!(tasks::update(&mut p, &epic, fields, tasks::YOU).is_err());
        // Always written, so a shared board sends a cleared value.
        let json = serde_json::to_value(p.tasks.iter().find(|t| t.id == epic).unwrap()).unwrap();
        assert_eq!(json["properties"], json!({}));
    }

    #[test]
    fn values_a_teammate_left_behind_never_stop_an_edit() {
        use crate::tasks::{self, TaskFields};
        let mut p = project();
        // A teammate removed a property and an option, and made Project a single select: the definitions came
        // through sync, the values stayed on the task.
        p.tasks[0].properties = values(&[("project", &["odp", "dae"]), ("gone", &["x"]), ("tier", &["t9"])]);
        p.properties[0].kind = Kind::Select;
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.title = "A2".into();
        tasks::update(&mut p, "a", fields, tasks::YOU).unwrap();
        let task = &p.tasks[0];
        assert_eq!(task.title, "A2");
        assert_eq!(task.properties, values(&[("project", &["odp"])]));
        // A new value must still mean something.
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.properties = Some(values(&[("project", &["odp"]), ("gone", &["y"])]));
        assert!(tasks::update(&mut p, "a", fields, tasks::YOU).is_err());
        let v = checked_over(
            &p,
            values(&[("tier", &["t2"]), ("gone", &["x"])]),
            &values(&[("gone", &["x"])]),
        )
        .unwrap();
        assert_eq!(v, values(&[("tier", &["t2"])]));
    }

    #[test]
    fn copied_tasks_keep_the_values_both_projects_name() {
        let from = project();
        let mut to = project();
        to.properties[0].id = "client".into();
        to.properties[0].options.retain(|o| o.name != "DAE");
        to.properties.remove(1);
        let carried = carried(&from, &to, &values(&[("project", &["odp", "dae"]), ("tier", &["t2"])]));
        assert_eq!(carried, values(&[("client", &["odp"])]));
    }

    #[test]
    fn removed_properties_and_options_leave_no_values() {
        let mut p = project();
        p.tasks[0].properties = values(&[("project", &["odp", "dae"]), ("tier", &["t2"])]);
        p.services[0].properties = values(&[("project", &["dae"])]);
        let mut properties = p.properties.clone();
        properties.remove(1);
        properties[0].options.retain(|o| o.id != "dae");
        apply(&mut p, properties).unwrap();
        assert_eq!(p.tasks[0].properties, values(&[("project", &["odp"])]));
        assert!(p.services[0].properties.is_empty());
        // Unknown values (a teammate removed an option) are ignored where they are read.
        p.tasks[1].properties = values(&[("project", &["gone", "odp"]), ("gone", &["x"])]);
        assert_eq!(known(&p, &p.tasks[1].properties), values(&[("project", &["odp"])]));
        assert_eq!(
            in_words(&p, "project", &p.tasks[0].properties).as_deref(),
            Some("Project: ODP")
        );
    }
}
