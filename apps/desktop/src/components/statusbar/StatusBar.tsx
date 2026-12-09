import { PanelLeft, PanelLeftClose } from 'lucide-react';

import type { Project } from '@/lib/api';
import { commandShortcut } from '@/lib/commands';
import type { Agents } from '@/lib/useAgents';

import { AppUpdateSegment } from './AppUpdateSegment';
import { BranchSegment } from './BranchSegment';
import { KeepAwakeSegment } from './KeepAwakeSegment';
import { PortsSegment } from './PortsSegment';
import { ProblemsSegment } from './ProblemsSegment';
import { QuotaSegments } from './QuotaSegment';
import { ResourcesSegment } from './ResourcesSegment';
import { UpdatesSegment } from './UpdatesSegment';

/** The window's bottom bar: agent quotas on the left, the Mac's state on the right. */
export function StatusBar({
  agents,
  projects,
  onOpenAgents,
  sidebar,
  onToggleSidebar,
}: {
  agents: Agents;
  projects: Project[];
  onOpenAgents: () => void;
  /** The projects' bar on the left is shown. */
  sidebar: boolean;
  onToggleSidebar: () => void;
}) {
  const Toggle = sidebar ? PanelLeftClose : PanelLeft;
  return (
    <footer className="flex h-8 shrink-0 items-center gap-1 px-2 text-xs select-none">
      <button
        type="button"
        onClick={onToggleSidebar}
        aria-pressed={!sidebar}
        title={`${sidebar ? 'Hide' : 'Show'} the projects (${commandShortcut('toggleProjects')})`}
        className="flex size-6 items-center justify-center rounded text-muted transition-colors hover:bg-hover hover:text-foreground"
      >
        <Toggle className="size-4" />
      </button>
      <BranchSegment />
      <QuotaSegments agents={agents} onOpenAgents={onOpenAgents} />
      <ProblemsSegment />
      <div className="flex-1" />
      <KeepAwakeSegment />
      <UpdatesSegment />
      <ResourcesSegment projects={projects} />
      <PortsSegment projects={projects} />
      <AppUpdateSegment />
    </footer>
  );
}
