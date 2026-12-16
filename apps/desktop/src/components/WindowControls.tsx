import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useState } from 'react';

import { native } from '@/lib/native';
import { isWindows } from '@/lib/platform';

/** True on Windows in the app, where the window has no frame of its own and AVA draws its caption buttons. */
export const drawsWindowControls = isWindows && native;

/** The caption buttons' width together: the title bars keep their content clear of it. */
export const WINDOW_CONTROLS_WIDTH = 138;

/**
 * Windows' caption buttons (minimize, maximize or restore, close), as Windows 11 draws them: its own icon font, 46 px
 * each, the close one red under the pointer. Pinned to the window's top right corner, above everything, so the window
 * can always be closed. Nothing on a Mac (traffic lights) or Linux (its own title bar).
 */
export function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!drawsWindowControls) return undefined;
    const window = getCurrentWindow();
    const read = () => void window.isMaximized().then(setMaximized, () => undefined);
    read();
    const stop = window.onResized(read);
    return () => void stop.then((unlisten) => unlisten());
  }, []);
  if (!drawsWindowControls) return null;
  const window = getCurrentWindow();
  return (
    <div className="fixed top-0 right-0 z-[200] flex h-8 select-none" style={{ width: WINDOW_CONTROLS_WIDTH }}>
      <Caption label="Minimize" glyph={''} onClick={() => void window.minimize()} />
      <Caption
        label={maximized ? 'Restore' : 'Maximize'}
        glyph={maximized ? '' : ''}
        onClick={() => void window.toggleMaximize()}
      />
      <Caption label="Close" glyph={''} close onClick={() => void window.close()} />
    </div>
  );
}

function Caption({
  label,
  glyph,
  close = false,
  onClick,
}: {
  label: string;
  glyph: string;
  close?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      tabIndex={-1}
      onClick={onClick}
      className={`grid h-full w-[46px] place-items-center text-[10px] text-muted transition-colors duration-100 ${
        close
          ? 'hover:bg-[#c42b1c] hover:text-white active:bg-[#c42b1c]/90'
          : 'hover:bg-hover hover:text-foreground active:bg-active'
      }`}
      style={{ fontFamily: "'Segoe Fluent Icons', 'Segoe MDL2 Assets'" }}
    >
      {glyph}
    </button>
  );
}
