import { emitTo, listen } from '@tauri-apps/api/event';
import { Menu } from '@tauri-apps/api/menu';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useRef, useState } from 'react';

import {
  COMPANION_ACTION,
  COMPANION_HOVER,
  COMPANION_PAD,
  COMPANION_READY,
  COMPANION_VIEW,
  type CompanionAction,
  type CompanionView,
  type PetAnim,
} from '@/lib/pets';

import { PetSprite } from './PetSprite';

const act = (action: CompanionAction) => void emitTo('main', COMPANION_ACTION, action);

/**
 * The desktop pet: the whole page of the companion's transparent window, the pet in its bottom right corner. It draws
 * what the app's window sends; it jumps when the cursor is on it, waves when clicked, and goes where it is dragged.
 */
export function CompanionWindow() {
  const [view, setView] = useState<CompanionView | null>(null);
  const [hover, setHover] = useState(false);
  const [waving, setWaving] = useState(false);
  const wave = useRef(0);
  const press = useRef<{ x: number; y: number; dragged: boolean } | null>(null);

  useEffect(() => {
    const stops = [
      listen<CompanionView>(COMPANION_VIEW, (e) => setView(e.payload)),
      listen<boolean>(COMPANION_HOVER, (e) => setHover(e.payload)),
    ];
    // Asked once listening, so the first view is not missed.
    void Promise.all(stops).then(() => emitTo('main', COMPANION_READY));
    return () => {
      window.clearTimeout(wave.current);
      for (const stop of stops) void stop.then((f) => f());
    };
  }, []);

  if (!view) return null;
  let anim: PetAnim = view.anim;
  if (hover) anim = 'jumping';
  if (waving) anim = 'waving';

  return (
    <div className="fixed inset-0 overflow-hidden">
      {hover && (
        <div
          role="status"
          className="absolute line-clamp-3 max-w-64 animate-pop rounded-lg border border-border-strong bg-panel px-2.5 py-1.5 text-xs shadow-[0_2px_8px_rgb(0_0_0/0.16)]"
          style={{ right: COMPANION_PAD, bottom: COMPANION_PAD + view.size + 6 }}
        >
          <span className="font-medium">{view.name}</span>
          <span className="text-muted">
            {' · '}
            {view.detail}
          </span>
        </div>
      )}
      <button
        type="button"
        aria-label={`${view.name}, your companion. Open its settings`}
        className="absolute cursor-default outline-none"
        style={{ right: COMPANION_PAD, bottom: COMPANION_PAD, filter: 'drop-shadow(0 4px 6px rgb(0 0 0 / 0.18))' }}
        onPointerEnter={() => setHover(true)}
        onPointerLeave={() => setHover(false)}
        onPointerDown={(e) => {
          if (e.button === 0) press.current = { x: e.screenX, y: e.screenY, dragged: false };
        }}
        onPointerMove={(e) => {
          const p = press.current;
          if (!p || p.dragged || e.buttons !== 1) return;
          if (Math.hypot(e.screenX - p.x, e.screenY - p.y) > 3) {
            p.dragged = true;
            void getCurrentWindow().startDragging();
          }
        }}
        onClick={() => {
          const dragged = press.current?.dragged ?? false;
          press.current = null;
          if (dragged) return;
          setWaving(true);
          window.clearTimeout(wave.current);
          wave.current = window.setTimeout(() => setWaving(false), 1100);
          act('open');
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          void Menu.new({
            items: [
              { text: 'Change pet…', action: () => act('open') },
              { item: 'Separator' },
              { text: 'Hide', action: () => act('hide') },
            ],
          }).then((menu) => menu.popup());
        }}
      >
        <PetSprite slug={view.slug} name={view.name} anim={anim} size={view.size} />
      </button>
    </div>
  );
}
