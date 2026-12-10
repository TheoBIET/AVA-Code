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

import type { CommandId } from '@/lib/commands';

import type { TabOption } from './Tabs';

export type ProjectTab =
  | 'overview'
  | 'tasks'
  | 'releases'
  | 'railway'
  | 'sessions'
  | 'team'
  | 'room'
  | 'code'
  | 'memory'
  | 'skills'
  | 'mcp';

/** A project's views, in the order ⌘⇧] and ⌘⇧[ go through them. */
export const PROJECT_TABS: TabOption<ProjectTab>[] = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid },
  { id: 'tasks', label: 'Tasks', icon: SquareKanban },
  { id: 'releases', label: 'Releases', icon: Rocket },
  { id: 'railway', label: 'Railway', icon: TrainFront },
  { id: 'sessions', label: 'Sessions', icon: GitBranch },
  { id: 'team', label: 'Team', icon: Users },
  { id: 'room', label: 'Room', icon: Building2 },
  { id: 'code', label: 'Code', icon: FileCode2 },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'skills', label: 'Skills', icon: Sparkles },
  { id: 'mcp', label: 'MCP', icon: Plug },
];

/** The five the sidebar shows; the others fold into More. */
export const MAIN_TABS: ProjectTab[] = ['overview', 'tasks', 'code', 'releases', 'memory'];

/** The command that opens a view, for the shortcut shown beside it. */
export const TAB_COMMANDS: Partial<Record<ProjectTab, CommandId>> = {
  overview: 'view.overview',
  tasks: 'view.tasks',
  sessions: 'view.sessions',
  code: 'view.code',
  skills: 'view.skills',
  mcp: 'view.mcp',
};
