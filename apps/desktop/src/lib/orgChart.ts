/*
 * A team's org chart (org_chart.rs), the parts that need no React: its nodes, where they sit until moved, who
 * reports to whom, and which department frames them. The Team page draws it (`components/team/OrgChart.tsx`).
 */
import type { Bot, Department, Member, OrgChart, Person, Project } from './api';

/** A node's box, as org_chart.rs reads it to find its department. */
export const NODE_WIDTH = 184;
export const NODE_HEIGHT = 56;
/** The room between laid-out nodes. */
const GAP_X = 32;
const GAP_Y = 84;

export const YOU = 'you';
export const ORCHESTRATOR = 'orchestrator';

export const EMPTY_CHART: OrgChart = { nodes: [], departments: [], links: [] };

/** Someone on the chart: the user, the project's orchestrator, a member (a bot in the team) or a person. */
export type ChartNode =
  | { id: string; kind: 'you'; name: string }
  | { id: string; kind: 'orchestrator'; name: string }
  | { id: string; kind: 'member'; name: string; member: Member; bot: Bot | null }
  | { id: string; kind: 'person'; name: string; person: Person };

export type Point = { x: number; y: number };

/** The team's chart, empty for a team from before charts. */
export function chartOf(project: Project): OrgChart {
  const chart = project.team?.chart;
  return {
    nodes: chart?.nodes ?? [],
    departments: chart?.departments ?? [],
    links: chart?.links ?? [],
  };
}

/** Every node of the team: you, the orchestrator, its members, then its people. */
export function chartNodes(project: Project, bots: Bot[]): ChartNode[] {
  const team = project.team;
  return [
    { id: YOU, kind: 'you', name: 'You' },
    { id: ORCHESTRATOR, kind: 'orchestrator', name: 'Orchestrator' },
    ...(team?.members ?? []).map((member): ChartNode => {
      // As `botOf` (workforce.ts), without its hooks: a private bot first, then a global one.
      const bot = [...(team?.bots ?? []), ...bots].find((b) => b.id === member.botId) ?? null;
      return { id: member.id, kind: 'member', name: bot?.name ?? 'Missing bot', member, bot };
    }),
    ...(team?.people ?? []).map((person): ChartNode => ({ id: person.id, kind: 'person', name: person.name, person })),
  ];
}

/** Who `id` reports to. */
export function managerOf(chart: OrgChart, id: string): string | null {
  return chart.links.find((l) => l.report === id)?.manager ?? null;
}

/** Who reports to `id`. */
export function reportsOf(chart: OrgChart, id: string): string[] {
  return chart.links.filter((l) => l.manager === id).map((l) => l.report);
}

/** `id`'s managers, nearest first, up to the top (a loop stops it). */
export function managersOf(chart: OrgChart, id: string): string[] {
  const line: string[] = [];
  let at = managerOf(chart, id);
  while (at && at !== id && !line.includes(at) && line.length < 12) {
    line.push(at);
    at = managerOf(chart, at);
  }
  return line;
}

/** Whether `report` reporting to `manager` would close a loop (or is someone reporting to themselves). */
export function makesLoop(chart: OrgChart, report: string, manager: string): boolean {
  return report === manager || managersOf(chart, manager).includes(report);
}

/** The chart with `report` reporting to `manager`, or to nobody: one manager each. */
export function withManager(chart: OrgChart, report: string, manager: string | null): OrgChart {
  const links = chart.links.filter((l) => l.report !== report);
  return { ...chart, links: manager ? [...links, { report, manager }] : links };
}

/** The chart without a node that left: its place and its lines. */
export function withoutNode(chart: OrgChart, id: string): OrgChart {
  return {
    ...chart,
    nodes: chart.nodes.filter((n) => n.id !== id),
    links: chart.links.filter((l) => l.report !== id && l.manager !== id),
  };
}

/** The node's name on the chart, for a manager line. */
export function nodeName(nodes: ChartNode[], id: string): string {
  return nodes.find((n) => n.id === id)?.name ?? 'Someone who left';
}

/** Where a node without a place starts: its row from its depth in the chart, else you, the orchestrator, the rest. */
function defaultDepth(node: ChartNode): number {
  if (node.kind === 'you' || node.kind === 'person') return 0;
  return node.kind === 'orchestrator' ? 1 : 2;
}

/**
 * Every node's place: the one saved, or one laid out in rows by depth (the manager's row plus one), left to right
 * past the placed nodes of that row.
 */
export function layout(nodes: ChartNode[], chart: OrgChart): Map<string, Point> {
  const places = new Map<string, Point>();
  for (const n of chart.nodes) places.set(n.id, { x: n.x, y: n.y });
  const ids = new Set(nodes.map((n) => n.id));
  const depth = (node: ChartNode): number => {
    const managers = managersOf(chart, node.id).filter((m) => ids.has(m));
    const top = nodes.find((n) => n.id === managers[managers.length - 1]);
    return managers.length + (top ? defaultDepth(top) : defaultDepth(node));
  };
  const rows = new Map<number, ChartNode[]>();
  for (const node of nodes) {
    if (places.has(node.id)) continue;
    const d = depth(node);
    rows.set(d, [...(rows.get(d) ?? []), node]);
  }
  for (const [d, row] of rows) {
    const y = d * (NODE_HEIGHT + GAP_Y);
    // Past anything already on this row.
    const taken = [...places.values()].filter((p) => Math.abs(p.y - y) < NODE_HEIGHT);
    let x = taken.length ? Math.max(...taken.map((p) => p.x)) + NODE_WIDTH + GAP_X : 0;
    for (const node of row) {
      places.set(node.id, { x, y });
      x += NODE_WIDTH + GAP_X;
    }
  }
  return places;
}

/** Whether a node at `at` sits in the department: its centre is inside the frame. */
export function inside(department: Department, at: Point): boolean {
  const cx = at.x + NODE_WIDTH / 2;
  const cy = at.y + NODE_HEIGHT / 2;
  return (
    cx >= department.x &&
    cx <= department.x + department.width &&
    cy >= department.y &&
    cy <= department.y + department.height
  );
}

/** The department a node sits in: the smallest frame around its centre. */
export function departmentAt(chart: OrgChart, at: Point | undefined): Department | null {
  if (!at) return null;
  const around = chart.departments.filter((d) => inside(d, at));
  around.sort((a, b) => a.width * a.height - b.width * b.height);
  return around[0] ?? null;
}

/** The elbow from a manager's bottom to a report's top. */
export function linkPath(manager: Point, report: Point): string {
  const from = { x: manager.x + NODE_WIDTH / 2, y: manager.y + NODE_HEIGHT };
  const to = { x: report.x + NODE_WIDTH / 2, y: report.y };
  const mid = from.y + (to.y - from.y) / 2;
  return `M ${from.x} ${from.y} V ${mid} H ${to.x} V ${to.y}`;
}

/** The names up a member's line on its project's chart, for the browser backend's inbox. */
export function managerLine(project: Project, bots: Bot[], id: string): string[] {
  const nodes = chartNodes(project, bots);
  return managersOf(chartOf(project), id).map((m) => nodeName(nodes, m));
}
