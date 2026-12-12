import { emitTo, listen } from '@tauri-apps/api/event';
import { Menu } from '@tauri-apps/api/menu';
import { useEffect, useRef, useState } from 'react';

import { api } from '@/lib/api';
import { pageScale } from '@/lib/appearance';
import { AVA_POINTER } from '@/lib/avaRig';
import {
  COMPANION_ACTION,
  COMPANION_CURSOR,
  COMPANION_READY,
  COMPANION_VIEW,
  type CompanionAction,
  type CompanionView,
} from '@/lib/pets';

import type { Box } from '../ava/carry';
import { Roamer } from '../ava/Roamer';

const act = (action: CompanionAction) => void emitTo('main', COMPANION_ACTION, action);

/** How often, at most, the companion tells the app where it is while it moves (the cursor watch reads it). */
const PLACE_EVERY = 80;

/**
 * The desktop companion (`companion.roam`): the whole page of the companion's transparent window, which covers the
 * screen's work area. The companion stands on its bottom (the Dock's line), can be carried anywhere on the screen and
 * dropped, and walks a little now and then. It draws what the app's window sends; the window lets clicks through
 * everywhere but on the companion, whose place this reports to the app.
 */
export function CompanionWindow() {
  const [view, setView] = useState<CompanionView | null>(null);
  const sent = useRef({ at: 0, held: false, timer: 0 });

  useEffect(() => {
    const stops = [
      listen<CompanionView>(COMPANION_VIEW, (e) => setView(e.payload)),
      // The cursor is seen by the app only: AVA's eyes follow it from here.
      listen<[number, number]>(COMPANION_CURSOR, (e) => {
        const scale = pageScale();
        const detail = [e.payload[0] / scale, e.payload[1] / scale];
        window.dispatchEvent(new CustomEvent(AVA_POINTER, { detail }));
      }),
    ];
    // Asked once listening, so the first view is not missed.
    void Promise.all(stops).then(() => emitTo('main', COMPANION_READY));
    const pending = sent.current;
    return () => {
      window.clearTimeout(pending.timer);
      for (const stop of stops) void stop.then((f) => f());
    };
  }, []);

  /** Where the companion is, in the window's points: at once when held or let go, else a few times a second. */
  function place(box: Box, held: boolean) {
    const s = sent.current;
    const send = () => {
      s.at = performance.now();
      s.held = held;
      const scale = pageScale();
      void api.companionHit(box.x * scale, box.y * scale, box.width * scale, box.height * scale, held).catch(() => {});
    };
    window.clearTimeout(s.timer);
    if (held !== s.held || performance.now() - s.at >= PLACE_EVERY) send();
    else s.timer = window.setTimeout(send, PLACE_EVERY);
  }

  if (!view) return null;
  return (
    <Roamer
      key={view.slug}
      character={{ slug: view.slug, name: view.name }}
      mood={view.anim}
      size={view.size}
      stageClassName="fixed inset-0"
      ground={(stage) => stage.clientHeight - 4}
      start={(_, room) => room - 24}
      storeKey="ava.companion.desktop"
      wander
      label={`${view.name}, your companion`}
      onPlace={place}
      onContextMenu={(e) => {
        e.preventDefault();
        void Menu.new({
          items: [
            { text: 'Companion settings…', action: () => act('open') },
            { item: 'Separator' },
            { text: 'Hide', action: () => act('hide') },
          ],
        }).then((menu) => menu.popup());
      }}
    />
  );
}
