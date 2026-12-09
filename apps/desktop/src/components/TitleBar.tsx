import { type ReactNode, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import type { Agents } from '@/lib/useAgents';

import { UsageRings } from './UsageRings';

const SLOT = 'title-bar-slot';

/**
 * The window's only bar, as in Orca: the traffic lights (placed by `trafficLightPosition` in tauri.conf.json), then
 * whatever the current view puts there through `TitleBarSlot` (its path, tabs and actions). The bar
 * and its empty space drag the window; a double click zooms it.
 */
export function TitleBar({ agents, onOpenAgents }: { agents: Agents; onOpenAgents: () => void }) {
  return (
    <div data-tauri-drag-region className="flex h-11 shrink-0 items-center gap-3 pr-3 pl-[92px] select-none">
      <div id={SLOT} data-tauri-drag-region className="flex h-full min-w-0 flex-1 items-center gap-1.5" />
      <UsageRings agents={agents} onOpenAgents={onOpenAgents} />
    </div>
  );
}

/** Renders its children in the title bar. */
export function TitleBarSlot({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setTarget(document.getElementById(SLOT)), []);
  return target ? createPortal(children, target) : null;
}
