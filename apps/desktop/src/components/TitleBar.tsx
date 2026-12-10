import { PanelLeft } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { commandShortcut } from '@/lib/commands';
import type { Agents } from '@/lib/useAgents';

import { IconButton } from './ui';
import { UsageRings } from './UsageRings';

const SLOT = 'title-bar-slot';

/**
 * The canvas's quiet top bar, right of the sidebar: whatever the current view puts there through `TitleBarSlot` (where
 * you are, its tabs and actions). It and its empty space drag the window; a double click zooms it. With the sidebar
 * hidden, it makes room for the traffic lights, offers the sidebar back and carries the agents' limits.
 */
export function TitleBar({
  agents,
  onOpenAgents,
  sidebar,
  onShowSidebar,
}: {
  agents: Agents;
  onOpenAgents: () => void;
  /** The sidebar shows (and holds the limits). */
  sidebar: boolean;
  onShowSidebar: () => void;
}) {
  return (
    <div
      data-tauri-drag-region
      className={`flex h-[52px] shrink-0 items-center gap-2 pr-4 select-none ${sidebar ? 'pl-1' : 'pl-[84px]'}`}
    >
      {!sidebar && (
        <IconButton label={`Show the sidebar (${commandShortcut('toggleProjects') ?? ''})`} onClick={onShowSidebar}>
          <PanelLeft className="size-4" />
        </IconButton>
      )}
      <div id={SLOT} data-tauri-drag-region className="flex h-full min-w-0 flex-1 items-center gap-1.5" />
      {!sidebar && <UsageRings agents={agents} onOpenAgents={onOpenAgents} />}
    </div>
  );
}

/** Renders its children in the title bar. */
export function TitleBarSlot({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setTarget(document.getElementById(SLOT)), []);
  return target ? createPortal(children, target) : null;
}
