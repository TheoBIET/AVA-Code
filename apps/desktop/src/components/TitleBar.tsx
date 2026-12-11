import { type ReactNode, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { isMac } from '@/lib/platform';

const SLOT = 'title-bar-slot';

/**
 * The canvas's quiet top bar, right of the sidebar: whatever the current view puts there through `TitleBarSlot` (where
 * you are and the view's actions). It and its empty space drag the window; a double click zooms it. Before the sidebar
 * shows (while the projects load), it makes room for the traffic lights.
 */
export function TitleBar({ sidebar }: { sidebar: boolean }) {
  return (
    <div
      data-tauri-drag-region
      className={`flex h-[52px] shrink-0 items-center gap-2 pr-4 select-none ${sidebar || !isMac ? 'pl-1' : 'pl-[84px]'}`}
    >
      <div id={SLOT} data-tauri-drag-region className="flex h-full min-w-0 flex-1 items-center gap-1.5" />
    </div>
  );
}

/** Renders its children in the title bar. */
export function TitleBarSlot({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setTarget(document.getElementById(SLOT)), []);
  return target ? createPortal(children, target) : null;
}
