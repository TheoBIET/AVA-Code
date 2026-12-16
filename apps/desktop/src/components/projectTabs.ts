import {
  BrainIcon,
  BuildingOfficeIcon,
  FileCodeIcon,
  FlowArrowIcon,
  KanbanIcon,
  PersonSimpleRunIcon,
  PenNibIcon,
  PlugIcon,
  RocketIcon,
  SparkleIcon,
  SquaresFourIcon,
  TrayIcon,
  UsersIcon,
} from '@getnothing/icons';
import { useState } from 'react';

import type { Project } from '@/lib/api';
import { CloudflareIcon, DockerIcon, RailwayIcon } from '@/lib/brandIcons';
import { useCloudflareShown } from '@/lib/cloudflare';
import { sprintsOn } from '@/lib/sprints';
import { addonsShown, arrangeWithAddons, landingView, type ViewSlot } from '@/lib/viewLayout';

import type { TabOption } from './Tabs';

export type ProjectTab =
  | 'overview'
  | 'inbox'
  | 'tasks'
  | 'sprint'
  | 'releases'
  | 'railway'
  | 'cloudflare'
  | 'team'
  | 'automations'
  | 'code'
  | 'design'
  | 'memory'
  | 'skills'
  | 'docker';

/**
 * A project's views in their default order: the daily ones first (its Inbox: what in it needs the user), then the
 * team, its tools and its hosting. The user
 * arranges them (`useProjectViews`); ⌘⇧] and ⌘⇧[ and ⌃1…⌃9 follow that order.
 */
export const PROJECT_TABS: TabOption<ProjectTab>[] = [
  { id: 'overview', label: 'Overview', icon: SquaresFourIcon },
  { id: 'inbox', label: 'Inbox', icon: TrayIcon },
  { id: 'tasks', label: 'Tasks', icon: KanbanIcon },
  { id: 'sprint', label: 'Sprint', icon: PersonSimpleRunIcon },
  { id: 'code', label: 'Code', icon: FileCodeIcon },
  { id: 'design', label: 'Design', icon: PenNibIcon },
  { id: 'releases', label: 'Releases', icon: RocketIcon },
  { id: 'memory', label: 'Memory', icon: BrainIcon },
  { id: 'team', label: 'Team', icon: UsersIcon },
  { id: 'automations', label: 'Automations', icon: FlowArrowIcon },
  { id: 'skills', label: 'Skills & MCP', icon: SparkleIcon },
  { id: 'railway', label: 'Railway', icon: RailwayIcon },
  { id: 'cloudflare', label: 'Cloudflare', icon: CloudflareIcon },
  { id: 'docker', label: 'Docker', icon: DockerIcon },
];

/**
 * The add-ons: views a project adds from the gallery (the views' +) and removes there, their data kept; what each is
 * for, as the gallery says it. Every other view is a core one, which every project has: Overview, Inbox, Tasks, Code
 * and Team; Sprint too, in a project that uses sprints.
 */
export const PROJECT_ADDONS: Partial<Record<ProjectTab, string>> = {
  releases: 'Its versions, their notes and what ships next.',
  memory: "The project's notes in the agents' shared vault.",
  automations: 'Runs started on a schedule or by a board event.',
  skills: "Its agents' skills and MCP servers.",
  design: 'A canvas of live frames of its app, for variants and reviews.',
  railway: 'Deployments, services, logs and usage on Railway.',
  cloudflare: 'Its domain: DNS, Workers, Pages and R2.',
  docker: 'Containers from its Docker files, and their stats.',
};

const ADDON_IDS = new Set(PROJECT_TABS.map((t) => t.id).filter((id) => PROJECT_ADDONS[id] !== undefined));

/** Whether a view is an add-on rather than a core view. */
export function isProjectAddon(id: string): id is ProjectTab {
  return PROJECT_TABS.some((t) => t.id === id && ADDON_IDS.has(t.id));
}

/**
 * The view to land on when switching to a project with the view open elsewhere: the same one, unless it is an add-on
 * this project chose not to have (its Overview then). A project from before add-ons keeps it, as it did.
 */
export function landingTab(project: Pick<Project, 'addons'> | undefined, tab: ProjectTab): ProjectTab {
  return landingView(project?.addons, ADDON_IDS, tab, 'overview');
}

/** A project's views and its add-ons. */
export type ProjectViews = {
  /** Its views as its user arranged them: the core ones, listed or hidden, and the add-ons it has, listed. */
  slots: ViewSlot<ProjectTab>[];
  /** The add-ons it has. */
  added: ProjectTab[];
  /** Whether it chose them; a project from before add-ons has the ones it listed until it adds or removes one. */
  chosen: boolean;
};

/**
 * A project's views and add-ons. A project from before add-ons (`addons` unset) keeps what it listed: Railway and
 * Cloudflare once it had one (a linked Railway project, a Cloudflare zone or token), Design once turned on, the others
 * unless hidden. Overview is always listed.
 */
export function useProjectAddons(project: Project | null): ProjectViews {
  const cloudflare = useCloudflareShown(project);
  // Sprint is not a view at all of a project that doesn't use sprints.
  const all = PROJECT_TABS.map((t) => t.id).filter((id) => id !== 'sprint' || sprintsOn(project));
  let added: ProjectTab[];
  if (project?.addons) {
    added = project.addons.filter(isProjectAddon);
  } else {
    const auto = new Set<ProjectTab>(['design', 'docker']);
    if (!project?.railwayProjectId) auto.add('railway');
    if (!cloudflare) auto.add('cloudflare');
    added = addonsShown(all, project?.tabLayout, auto, ADDON_IDS, 'overview');
  }
  const slots = arrangeWithAddons(all, project?.tabLayout, ADDON_IDS, new Set(added), 'overview');
  return { slots, added, chosen: Boolean(project?.addons) };
}

/** A project's views as its user arranged them; ⌘⇧] and ⌘⇧[ and ⌃1…⌃9 follow the ones listed. */
export function useProjectViews(project: Project | null): ViewSlot<ProjectTab>[] {
  return useProjectAddons(project).slots;
}

/** The halves of a view that holds two, switched in the title bar. */
export type TeamPart = 'members' | 'room';
export type SkillsPart = 'skills' | 'mcp';

export const TEAM_PARTS: TabOption<TeamPart>[] = [
  { id: 'members', label: 'Members', icon: UsersIcon },
  { id: 'room', label: 'Room', icon: BuildingOfficeIcon },
];

export const SKILLS_PARTS: TabOption<SkillsPart>[] = [
  { id: 'skills', label: 'Skills', icon: SparkleIcon },
  { id: 'mcp', label: 'MCP servers', icon: PlugIcon },
];

type Parts = { team: TeamPart; skills: SkillsPart };

const PARTS: { [T in keyof Parts]: TabOption<Parts[T]>[] } = {
  team: TEAM_PARTS,
  skills: SKILLS_PARTS,
};
const PART_KEY = (tab: keyof Parts) => `ava.part.${tab}`;

/** The half last shown, else the first. */
function savedPart<T extends keyof Parts>(tab: T): Parts[T] {
  const options: TabOption<Parts[T]>[] = PARTS[tab];
  const value = localStorage.getItem(PART_KEY(tab));
  const saved = options.find((o) => o.id === value) ?? options[0];
  if (!saved) throw new Error(`No parts for ${tab}`);
  return saved.id;
}

/** Remembers which half of a view to show; read when a project view first mounts. */
export function setPart<T extends keyof Parts>(tab: T, part: Parts[T]) {
  localStorage.setItem(PART_KEY(tab), part);
}

/** Which half of a view shows, remembered across projects and launches. */
export function usePart<T extends keyof Parts>(tab: T): [Parts[T], (part: Parts[T]) => void] {
  const [part, set] = useState(() => savedPart(tab));
  return [
    part,
    (next) => {
      setPart(tab, next);
      set(next);
    },
  ];
}

/**
 * Views that were merged into another or taken out, and where they lead now, so a saved page or a link from before
 * still lands somewhere: the Room is half of Team, MCP half of Skills, and sessions live in the sidebar.
 */
const MOVED: Record<string, () => ProjectTab> = {
  room: () => {
    setPart('team', 'room');
    return 'team';
  },
  mcp: () => {
    setPart('skills', 'mcp');
    return 'skills';
  },
  sessions: () => 'overview',
};

/** A saved view's id as a view of today, or null when it is none. */
export function toProjectTab(id: unknown): ProjectTab | null {
  if (typeof id !== 'string') return null;
  const tab = PROJECT_TABS.find((t) => t.id === id)?.id;
  if (tab) return tab;
  return Object.hasOwn(MOVED, id) ? (MOVED[id]?.() ?? null) : null;
}
