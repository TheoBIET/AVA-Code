import {
  Brain,
  Building2,
  FileCode2,
  GitBranch,
  LayoutGrid,
  Plug,
  Rocket,
  Sparkles,
  SquareKanban,
  TrainFront,
  Users,
} from 'lucide-react';
import { useState } from 'react';

import type { CommandId } from '@/lib/commands';

import type { TabOption } from './Tabs';

export type ProjectTab =
  | 'overview'
  | 'tasks'
  | 'releases'
  | 'railway'
  | 'sessions'
  | 'team'
  | 'code'
  | 'memory'
  | 'skills';

/** A project's views, in the order ⌘⇧] and ⌘⇧[ go through them. */
export const PROJECT_TABS: TabOption<ProjectTab>[] = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid },
  { id: 'tasks', label: 'Tasks', icon: SquareKanban },
  { id: 'releases', label: 'Releases', icon: Rocket },
  { id: 'railway', label: 'Railway', icon: TrainFront },
  { id: 'sessions', label: 'Sessions', icon: GitBranch },
  { id: 'team', label: 'Team', icon: Users },
  { id: 'code', label: 'Code', icon: FileCode2 },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'skills', label: 'Skills & MCP', icon: Sparkles },
];

/** The five the sidebar shows; the others fold into More. */
export const MAIN_TABS: ProjectTab[] = ['overview', 'tasks', 'code', 'releases', 'memory'];

/** The command that opens a view, for the shortcut shown beside it. */
export const TAB_COMMANDS: Partial<Record<ProjectTab, CommandId>> = {
  overview: 'view.overview',
  tasks: 'view.tasks',
  sessions: 'view.sessions',
  team: 'view.team',
  code: 'view.code',
  skills: 'view.skills',
};

/** The halves of a view that holds two, switched in the title bar. */
export type TeamPart = 'members' | 'room';
export type SkillsPart = 'skills' | 'mcp';

export const TEAM_PARTS: TabOption<TeamPart>[] = [
  { id: 'members', label: 'Members', icon: Users },
  { id: 'room', label: 'Room', icon: Building2 },
];

export const SKILLS_PARTS: TabOption<SkillsPart>[] = [
  { id: 'skills', label: 'Skills', icon: Sparkles },
  { id: 'mcp', label: 'MCP servers', icon: Plug },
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
 * still lands somewhere: the Room is half of Team, MCP half of Skills.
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
};

/** A saved view's id as a view of today, or null when it is none. */
export function toProjectTab(id: unknown): ProjectTab | null {
  if (typeof id !== 'string') return null;
  const tab = PROJECT_TABS.find((t) => t.id === id)?.id;
  if (tab) return tab;
  return Object.hasOwn(MOVED, id) ? (MOVED[id]?.() ?? null) : null;
}
