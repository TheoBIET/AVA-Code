import type { Project } from '@/lib/api';

import { AppUpdateSegment } from './AppUpdateSegment';
import { BranchSegment } from './BranchSegment';
import { CompanionSegment } from './CompanionSegment';
import { KeepAwakeSegment } from './KeepAwakeSegment';
import { PortsSegment } from './PortsSegment';
import { ProblemsSegment } from './ProblemsSegment';
import { ResourcesSegment } from './ResourcesSegment';
import { UpdatesSegment } from './UpdatesSegment';

/**
 * The window's bottom bar, one quiet line under the canvas: the branch and problems on the left, the Mac's state on
 * the right. Only an agent waiting for you moves.
 */
export function StatusBar({ projects }: { projects: Project[] }) {
  return (
    <footer className="flex h-7 shrink-0 items-center gap-1 pr-2.5 pl-1 text-[11.5px] text-faint select-none">
      <BranchSegment />
      <ProblemsSegment />
      <div className="flex-1" />
      <CompanionSegment />
      <KeepAwakeSegment />
      <UpdatesSegment />
      <ResourcesSegment />
      <PortsSegment projects={projects} />
      <AppUpdateSegment />
    </footer>
  );
}
