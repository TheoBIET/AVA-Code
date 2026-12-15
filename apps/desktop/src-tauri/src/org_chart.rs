//! A project team's org chart (the Team page): where each node sits on the canvas, the departments that frame them,
//! and who reports to whom. A node is the user (`you`), the project's orchestrator (`orchestrator`), a member (its
//! id) or a person of the team (their id).
//!
//! The lines mean something, softly: the team's tools offer a caller its reports first as delegation targets, and an
//! ask from a member shows its manager line. Nothing is refused because of them yet.

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::bots::{self, ORCHESTRATOR, YOU};
use crate::projects::find;
use crate::store::{Data, Project, Store};

type Result<T> = std::result::Result<T, String>;

/// A node's box on the canvas, as the UI draws it (`lib/orgChart.ts`): a node is in a department when
/// its centre is inside the department's frame.
pub const NODE_WIDTH: f64 = 184.0;
pub const NODE_HEIGHT: f64 = 56.0;

/// A department's name, at most.
const NAME_MAX: usize = 60;

/// How far up a manager line is followed: a chart deeper than this is cut there.
const DEPTH_MAX: usize = 12;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgChart {
    /// Nodes placed by hand; the others are laid out by the UI until they are moved.
    #[serde(default)]
    pub nodes: Vec<ChartNode>,
    #[serde(default)]
    pub departments: Vec<Department>,
    #[serde(default)]
    pub links: Vec<ReportLine>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartNode {
    pub id: String,
    pub x: f64,
    pub y: f64,
}

/// A named, coloured frame grouping the nodes inside it (Backend, Frontend, QA…).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Department {
    pub id: String,
    pub name: String,
    /// One of the cover colours (`blue`, `teal`…).
    #[serde(default)]
    pub color: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// `report` reports to `manager`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportLine {
    pub report: String,
    pub manager: String,
}

impl OrgChart {
    /// Who `id` reports to.
    pub fn manager_of(&self, id: &str) -> Option<&str> {
        self.links.iter().find(|l| l.report == id).map(|l| l.manager.as_str())
    }

    /// Who reports to `id`, in the chart's order.
    pub fn reports_of(&self, id: &str) -> Vec<&str> {
        self.links
            .iter()
            .filter(|l| l.manager == id)
            .map(|l| l.report.as_str())
            .collect()
    }

    /// `id`'s managers, nearest first, up to the top of the chart.
    pub fn managers_of(&self, id: &str) -> Vec<&str> {
        let mut line: Vec<&str> = Vec::new();
        let mut at = id;
        while let Some(next) = self.manager_of(at) {
            if next == id || line.contains(&next) || line.len() >= DEPTH_MAX {
                break;
            }
            line.push(next);
            at = next;
        }
        line
    }

    /// Everyone under `id`: its reports, theirs, and so on down, nearest first.
    pub fn under(&self, id: &str) -> Vec<&str> {
        let mut all: Vec<&str> = Vec::new();
        let mut next = 0;
        let mut at = id;
        loop {
            for report in self.reports_of(at) {
                if report != id && !all.contains(&report) {
                    all.push(report);
                }
            }
            let Some(below) = all.get(next) else { break };
            at = below;
            next += 1;
        }
        all
    }

    /// Keeps only the nodes `known` holds: a chart saved from a page opened before a member left does not bring its
    /// place and lines back.
    fn only(&mut self, known: impl Fn(&str) -> bool) {
        self.nodes.retain(|n| known(&n.id));
        self.links.retain(|l| known(&l.report) && known(&l.manager));
    }

    /// Whether following `id`'s managers comes back to it.
    fn in_loop(&self, id: &str) -> bool {
        let mut at = id;
        for _ in 0..=self.links.len() {
            match self.manager_of(at) {
                Some(next) if next == id => return true,
                Some(next) => at = next,
                None => return false,
            }
        }
        true
    }

    /// The department `id` sits in: the smallest frame around its centre.
    pub fn department_of(&self, id: &str) -> Option<&Department> {
        let node = self.nodes.iter().find(|n| n.id == id)?;
        let (cx, cy) = (node.x + NODE_WIDTH / 2.0, node.y + NODE_HEIGHT / 2.0);
        self.departments
            .iter()
            .filter(|d| cx >= d.x && cx <= d.x + d.width && cy >= d.y && cy <= d.y + d.height)
            .min_by(|a, b| (a.width * a.height).total_cmp(&(b.width * b.height)))
    }

    /// Forgets a node that left the team: its place and its lines (its reports then report to nobody).
    pub fn forget(&mut self, id: &str) {
        self.nodes.retain(|n| n.id != id);
        self.links.retain(|l| l.report != id && l.manager != id);
    }
}

/// The node an MCP caller is on the chart: a member, the orchestrator (the lead too: it leads the project as the
/// orchestrator does), or the user, whose agents act for them.
pub(crate) fn caller_node(caller: &crate::board::Caller) -> String {
    if let Some(member) = caller.member_id() {
        member.to_owned()
    } else if caller.orchestrator() || caller.lead() {
        ORCHESTRATOR.to_owned()
    } else {
        YOU.to_owned()
    }
}

/// A node's name: `You`, `Orchestrator`, a member's bot or a person.
pub(crate) fn node_name(data: &Data, project: &Project, id: &str) -> String {
    if let Some(person) = project.team.people.iter().find(|p| p.id == id) {
        return person.name.clone();
    }
    bots::display_name(data, project, id)
}

/// The names of `id`'s managers, nearest first: the line an ask from it is shown with.
pub(crate) fn manager_line(data: &Data, project: &Project, id: &str) -> Vec<String> {
    project
        .team
        .chart
        .managers_of(id)
        .into_iter()
        .map(|m| node_name(data, project, m))
        .collect()
}

/// Checks a chart the UI sends: numbers that are numbers, named departments, one manager per node, no one their own
/// manager, no loop.
fn clean(mut chart: OrgChart) -> Result<OrgChart> {
    let finite = |v: &[f64]| v.iter().all(|x| x.is_finite());
    let mut nodes: Vec<ChartNode> = Vec::new();
    for node in chart.nodes.drain(..).rev() {
        if !node.id.trim().is_empty() && finite(&[node.x, node.y]) && !nodes.iter().any(|n| n.id == node.id) {
            nodes.push(node);
        }
    }
    nodes.reverse();
    let mut departments: Vec<Department> = Vec::new();
    for mut d in chart.departments {
        if d.id.trim().is_empty() || departments.iter().any(|x| x.id == d.id) {
            continue;
        }
        if !finite(&[d.x, d.y, d.width, d.height]) {
            return Err(format!("The department {} has no place on the chart.", d.name));
        }
        d.name = d.name.trim().chars().take(NAME_MAX).collect();
        if d.name.is_empty() {
            d.name = "Department".into();
        }
        d.width = d.width.max(NODE_WIDTH);
        d.height = d.height.max(NODE_HEIGHT);
        departments.push(d);
    }
    let mut links: Vec<ReportLine> = Vec::new();
    for line in chart.links {
        if line.report.trim().is_empty() || line.manager.trim().is_empty() {
            continue;
        }
        if line.report == line.manager {
            return Err("No one reports to themselves.".into());
        }
        // One manager each: the last line given wins.
        links.retain(|l| l.report != line.report);
        links.push(line);
    }
    let chart = OrgChart {
        nodes,
        departments,
        links,
    };
    if chart.links.iter().any(|l| chart.in_loop(&l.report)) {
        return Err("These lines go round in a loop: someone would report to their own report.".into());
    }
    Ok(chart)
}

/// Saves the team's org chart: its nodes' places, its departments and who reports to whom.
#[tauri::command]
pub fn save_team_chart(store: State<'_, Store>, project_id: String, chart: OrgChart) -> Result<Project> {
    let mut chart = clean(chart)?;
    store.write(|d| {
        let project = find(d, &project_id)?;
        let team = &project.team;
        chart.only(|id| {
            id == YOU
                || id == ORCHESTRATOR
                || team.members.iter().any(|m| m.id == id)
                || team.people.iter().any(|p| p.id == id)
        });
        project.team.chart = chart;
        Ok(project.clone())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(report: &str, manager: &str) -> ReportLine {
        ReportLine {
            report: report.into(),
            manager: manager.into(),
        }
    }

    fn chart(links: Vec<ReportLine>) -> OrgChart {
        OrgChart {
            links,
            ..OrgChart::default()
        }
    }

    #[test]
    fn a_manager_line_goes_up_to_the_top() {
        let c = chart(vec![
            line("dev", "lead-dev"),
            line("lead-dev", ORCHESTRATOR),
            line(ORCHESTRATOR, YOU),
        ]);
        assert_eq!(c.managers_of("dev"), vec!["lead-dev", ORCHESTRATOR, YOU]);
        assert_eq!(c.reports_of(ORCHESTRATOR), vec!["lead-dev"]);
        assert!(c.managers_of(YOU).is_empty());
    }

    #[test]
    fn clean_keeps_one_manager_and_refuses_loops() {
        let c = clean(chart(vec![line("a", "b"), line("a", "c")])).unwrap();
        assert_eq!(c.links, vec![line("a", "c")]);
        assert!(clean(chart(vec![line("a", "a")])).is_err());
        assert!(clean(chart(vec![line("a", "b"), line("b", "c"), line("c", "a")])).is_err());
    }

    #[test]
    fn a_node_is_in_the_frame_around_its_centre() {
        let frame = |id: &str, x: f64, w: f64| Department {
            id: id.into(),
            name: id.into(),
            color: "blue".into(),
            x,
            y: 0.0,
            width: w,
            height: 200.0,
        };
        let c = OrgChart {
            nodes: vec![ChartNode {
                id: "dev".into(),
                x: 20.0,
                y: 20.0,
            }],
            departments: vec![frame("all", 0.0, 1000.0), frame("backend", 0.0, 300.0)],
            links: Vec::new(),
        };
        assert_eq!(c.department_of("dev").map(|d| d.id.as_str()), Some("backend"));
        assert!(c.department_of("qa").is_none());
    }

    #[test]
    fn an_old_team_loads_with_an_empty_chart() {
        let team: crate::bots::Team = serde_json::from_str(r#"{ "bots": [], "members": [] }"#).unwrap();
        assert_eq!(team.chart, OrgChart::default());
    }

    #[test]
    fn under_a_node_is_its_whole_subtree() {
        let c = chart(vec![
            line("dev", "lead-dev"),
            line("pay", "dev"),
            line("lead-dev", ORCHESTRATOR),
            line("qa", ORCHESTRATOR),
        ]);
        assert_eq!(c.under(ORCHESTRATOR), vec!["lead-dev", "qa", "dev", "pay"]);
        assert!(c.under("pay").is_empty());
    }

    #[test]
    fn a_saved_chart_keeps_only_the_team_s_nodes() {
        let mut c = OrgChart {
            nodes: vec![
                ChartNode {
                    id: "gone".into(),
                    x: 0.0,
                    y: 0.0,
                },
                ChartNode {
                    id: "dev".into(),
                    x: 0.0,
                    y: 0.0,
                },
            ],
            departments: Vec::new(),
            links: vec![line("dev", "gone"), line("dev", ORCHESTRATOR)],
        };
        c.only(|id| id == "dev" || id == ORCHESTRATOR);
        assert_eq!(c.nodes.len(), 1);
        assert_eq!(c.links, vec![line("dev", ORCHESTRATOR)]);
    }

    #[test]
    fn forgetting_a_node_drops_its_lines() {
        let mut c = chart(vec![line("dev", "lead"), line("lead", YOU)]);
        c.forget("lead");
        assert!(c.links.is_empty());
    }
}
