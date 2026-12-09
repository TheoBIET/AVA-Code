//! The projects rail as the user arranges it, as Discord's server list: projects in order, and folders of projects.

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::store::{Data, Store};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RailEntry {
    Project {
        id: String,
    },
    Folder {
        id: String,
        #[serde(default)]
        name: String,
        /// Shown unfolded.
        #[serde(default)]
        open: bool,
        projects: Vec<String>,
    },
}

/// The rail, every project in it once: projects it lacks go last, gone ones and empty folders leave, and a folder
/// of one becomes that project.
pub(crate) fn normalized(data: &Data) -> Vec<RailEntry> {
    let known: Vec<&str> = data.projects.iter().map(|p| p.id.as_str()).collect();
    let mut seen = std::collections::HashSet::new();
    let mut keep = |id: &String| known.contains(&id.as_str()) && seen.insert(id.clone());
    let mut rail = Vec::new();
    for entry in &data.rail {
        match entry {
            RailEntry::Project { id } => {
                if keep(id) {
                    rail.push(RailEntry::Project { id: id.clone() });
                }
            }
            RailEntry::Folder {
                id,
                name,
                open,
                projects,
            } => {
                let projects: Vec<String> = projects.iter().filter(|p| keep(p)).cloned().collect();
                match projects.len() {
                    0 => {}
                    1 => rail.push(RailEntry::Project {
                        id: projects[0].clone(),
                    }),
                    _ => rail.push(RailEntry::Folder {
                        id: id.clone(),
                        name: name.trim().to_owned(),
                        open: *open,
                        projects,
                    }),
                }
            }
        }
    }
    for id in known {
        if !seen.contains(id) {
            rail.push(RailEntry::Project { id: id.to_owned() });
        }
    }
    rail
}

#[tauri::command]
pub fn project_rail(store: State<'_, Store>) -> Vec<RailEntry> {
    store.read(normalized)
}

/// Saves the rail, and puts the projects in its order, so shortcuts (⌘1…⌘9) follow what the rail shows.
#[tauri::command]
pub fn set_project_rail(store: State<'_, Store>, rail: Vec<RailEntry>) -> Result<Vec<RailEntry>, String> {
    store.write(|d| {
        d.rail = rail;
        d.rail = normalized(d);
        let order: Vec<String> = d
            .rail
            .iter()
            .flat_map(|e| match e {
                RailEntry::Project { id } => vec![id.clone()],
                RailEntry::Folder { projects, .. } => projects.clone(),
            })
            .collect();
        d.projects
            .sort_by_key(|p| order.iter().position(|id| *id == p.id).unwrap_or(usize::MAX));
        Ok(d.rail.clone())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(ids: &[&str], rail: Vec<RailEntry>) -> Data {
        let mut d = Data::default();
        for id in ids {
            let mut p: crate::store::Project = serde_json::from_value(serde_json::json!({
                "id": id, "name": id, "createdAt": 0, "services": []
            }))
            .unwrap();
            p.id = (*id).to_owned();
            d.projects.push(p);
        }
        d.rail = rail;
        d
    }

    fn project(id: &str) -> RailEntry {
        RailEntry::Project { id: id.into() }
    }

    fn folder(ids: &[&str]) -> RailEntry {
        RailEntry::Folder {
            id: "f".into(),
            name: " Work ".into(),
            open: false,
            projects: ids.iter().map(|s| (*s).to_owned()).collect(),
        }
    }

    #[test]
    fn keeps_every_project_once() {
        let d = data(&["a", "b", "c", "d"], vec![project("c"), folder(&["a", "x", "c", "b"])]);
        assert_eq!(
            normalized(&d),
            vec![
                project("c"),
                RailEntry::Folder {
                    id: "f".into(),
                    name: "Work".into(),
                    open: false,
                    projects: vec!["a".into(), "b".into()]
                },
                project("d"),
            ]
        );
    }

    #[test]
    fn a_folder_of_one_is_its_project() {
        let d = data(&["a", "b"], vec![folder(&["b", "gone"])]);
        assert_eq!(normalized(&d), vec![project("b"), project("a")]);
    }
}
