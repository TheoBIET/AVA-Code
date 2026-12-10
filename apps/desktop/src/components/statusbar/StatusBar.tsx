import { type ReactNode, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import type { Project } from '@/lib/api';

import { AppUpdateSegment } from './AppUpdateSegment';
import { BranchSegment } from './BranchSegment';
import { CompanionSegment } from './CompanionSegment';
import { KeepAwakeSegment } from './KeepAwakeSegment';
import { PortsSegment } from './PortsSegment';
import { ProblemsSegment } from './ProblemsSegment';
import { ResourcesSegment } from './ResourcesSegment';
import { UpdatesSegment } from './UpdatesSegment';

const SLOT = 'status-bar-slot';

/**
 * The window's bottom bar, one quiet line under the canvas: the branch and problems on the left, the Mac's state on
 * the right. Only an agent waiting for you moves.
 */
export function StatusBar({ projects }: { projects: Project[] }) {
  return (
    <footer className="flex h-7 shrink-0 items-center gap-1 pr-2.5 pl-1 text-[11.5px] whitespace-nowrap text-faint select-none">
      <BranchSegment />
      <ProblemsSegment />
      <div className="flex-1" />
      <div id={SLOT} className="contents" />
      <CompanionSegment />
      <KeepAwakeSegment />
      <UpdatesSegment />
      <ResourcesSegment />
      <PortsSegment projects={projects} />
      <AppUpdateSegment />
    </footer>
  );
}

/** Renders its children in the status bar, before the Mac's state: the code editor's line, indentation, language. */
export function StatusBarSlot({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setTarget(document.getElementById(SLOT)), []);
  return target ? createPortal(children, target) : null;
}
