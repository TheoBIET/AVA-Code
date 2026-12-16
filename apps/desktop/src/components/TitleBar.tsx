import { type ReactNode, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { isMac } from '@/lib/platform';

import { WINDOW_CONTROLS_WIDTH, drawsWindowControls } from './WindowControls';

const SLOT = 'title-bar-slot';

/**
 * The canvas's quiet top bar, right of the sidebar: whatever the current view puts there through `TitleBarSlot` (where
 * you are and the view's actions). It and its empty space drag the window; a double click zooms it. Before the sidebar
 * shows (while the projects load), it makes room for the traffic lights. A view with a top row of its own (the Code
 * tab's tabs) shrinks it to the sidebar's top margin, so its content starts level with the sidebar; the slot stays,
 * hidden.
 */
export function TitleBar({ sidebar, compact, rail }: { sidebar: boolean; compact: boolean; rail: boolean }) {
  // Shrunk, the sidebar's own top: 8 px, or under the traffic lights when it is folded into its rail on a Mac.
  // On Windows it keeps room for the caption buttons at the top right (`WindowControls`): their 32 px row when shrunk.
  let height = 'h-[52px]';
  if (compact) height = isMac && rail ? 'h-11' : 'h-2';
  if (compact && drawsWindowControls) height = 'h-8';
  return (
    <div
      data-tauri-drag-region
      style={drawsWindowControls ? { paddingRight: WINDOW_CONTROLS_WIDTH + 8 } : undefined}
      className={`flex ${height} shrink-0 items-center gap-2 pr-4 select-none ${sidebar || !isMac ? 'pl-1' : 'pl-[84px]'}`}
    >
      <div
        id={SLOT}
        data-tauri-drag-region
        className={`h-full min-w-0 flex-1 items-center gap-1.5 ${compact ? 'hidden' : 'flex'}`}
      />
    </div>
  );
}

/** Renders its children in the title bar. */
export function TitleBarSlot({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setTarget(document.getElementById(SLOT)), []);
  return target ? createPortal(children, target) : null;
}
