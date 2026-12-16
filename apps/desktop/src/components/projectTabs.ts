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
  UsersIcon,
} from '@getnothing/icons';
import { useState } from 'react';

import type { Project } from '@/lib/api';
import { CloudflareIcon, RailwayIcon } from '@/lib/brandIcons';
import { useCloudflareShown } from '@/lib/cloudflare';
import { sprintsOn } from '@/lib/sprints';
import { arrangeViews, type ViewSlot } from '@/lib/viewLayout';

import type { TabOption } from './Tabs';

export type ProjectTab =
  | 'overview'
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
  | 'skills';

/**
 * A project's views in their default order: the daily ones first, then the team, its tools and its hosting. The user
 * arranges them (`useProjectViews`); ⌘⇧] and ⌘⇧[ and ⌃1…⌃9 follow that order.
 */
export const PROJECT_TABS: TabOption<ProjectTab>[] = [
  { id: 'overview', label: 'Overview', icon: SquaresFourIcon },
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
];

/**
 * A project's views as its user arranged them, every one of them: in their order, each listed in the sidebar or not.
 * Until they arrange them, Railway and Cloudflare are listed once the project has one (a linked Railway project, a
 * Cloudflare zone or token). Design is hidden until a project turns it on. Sprint is not a view at all of a project
 * that doesn't use sprints. Overview is always listed.
 */
export function useProjectViews(project: Project | null): ViewSlot<ProjectTab>[] {
  const cloudflare = useCloudflareShown(project);
  const auto = new Set<ProjectTab>(['design']);
  if (!project?.railwayProjectId) auto.add('railway');
  if (!cloudflare) auto.add('cloudflare');
  return arrangeViews(
    PROJECT_TABS.map((t) => t.id).filter((id) => id !== 'sprint' || sprintsOn(project)),
    project?.tabLayout,
    auto,
    'overview',
  );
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
