import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useRef, useState } from 'react';

import { api } from '@/lib/api';
import { setSetting } from '@/lib/appearance';
import { useCompanionTime } from '@/lib/companionTime';
import { native } from '@/lib/native';
import {
  COMPANION_ACTION,
  COMPANION_ENABLED_KEY,
  COMPANION_READY,
  COMPANION_VIEW,
  COMPANION_WINDOW,
  type CompanionAction,
  type CompanionView,
  companionMood,
  petName,
  type PetAnim,
  useCompanion,
  useCompanionSettings,
  useInstalledPets,
} from '@/lib/pets';
import { useSessionStates } from '@/lib/sessionActivity';
import { useMemberStates } from '@/lib/workforce';

import { useOverlay } from '../Overlay';
import { PetSprite } from './PetSprite';

/**
 * The companion: it mirrors what the agents do (running while one works, waiting when one needs you), jumps when
 * hovered, waves when clicked. By default it lives in AVA's window, bottom right above the status bar; with
 * `companion.roam` on, the app puts it on the desktop instead, in a window of its own (`CompanionWindow`) this sends
 * what to show. Its time with you is counted while it shows.
 */
export function CompanionOverlay({ onOpenSettings }: { onOpenSettings: () => void }) {
  const companion = useCompanion();
  const { enabled, size, roam } = useCompanionSettings();
  const { pets } = useInstalledPets();
  const members = useMemberStates();
  const sessions = useSessionStates();
  const { openMenu } = useOverlay();
  const [hover, setHover] = useState(false);
  const [waving, setWaving] = useState(false);
  const wave = useRef(0);
  const slug = companion?.pet ?? null;
  const visible = enabled && slug !== null;
  // Only the app has a desktop to roam; a browser keeps the pet in the page.
  const desktop = native && roam;
  useCompanionTime(slug, visible);
  useEffect(() => () => window.clearTimeout(wave.current), []);

  const name = slug ? petName(pets, slug) : '';
  const mood = companionMood(members, sessions);
  useDesktopPet(visible && desktop && slug ? { slug, name, anim: mood, size } : null, onOpenSettings);
  if (desktop || !visible || !slug) return null;

  let anim: PetAnim = mood;
  if (hover) anim = 'jumping';
  if (waving) anim = 'waving';

  return (
    <div
      className="fixed right-4 bottom-10 z-40"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button
        type="button"
        aria-label={`${name}, your companion. Open its settings`}
        onClick={() => {
          setWaving(true);
          window.clearTimeout(wave.current);
          wave.current = window.setTimeout(() => setWaving(false), 1100);
          onOpenSettings();
        }}
        onContextMenu={(e) =>
          openMenu(e, [
            { label: 'Hide', onSelect: () => void setSetting(COMPANION_ENABLED_KEY, false) },
            { label: 'Change pet…', onSelect: onOpenSettings },
            'separator',
            { label: 'Settings', onSelect: onOpenSettings },
          ])
        }
        className="block cursor-default rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        style={{ filter: 'drop-shadow(0 4px 6px rgb(0 0 0 / 0.18))' }}
      >
        <PetSprite slug={slug} name={name} anim={anim} size={size} />
      </button>
    </div>
  );
}

/**
 * Shows the pet on the desktop while `view` is set and keeps its window up to date; opens the settings or hides it
 * when the pet asks. Nothing in a browser.
 */
function useDesktopPet(view: CompanionView | null, onOpenSettings: () => void) {
  const latest = useRef(view);
  latest.current = view;
  const open = useRef(onOpenSettings);
  open.current = onOpenSettings;
  const shown = view !== null;
  const size = view?.size ?? 0;

  useEffect(() => {
    if (!native) return;
    void api.companionWindow(shown, size).catch(() => {});
  }, [shown, size]);

  const key = view ? JSON.stringify(view) : null;
  useEffect(() => {
    if (native && latest.current) void emitTo(COMPANION_WINDOW, COMPANION_VIEW, latest.current);
  }, [key]);

  useEffect(() => {
    if (!native) return undefined;
    const stops = [
      listen(COMPANION_READY, () => {
        if (latest.current) void emitTo(COMPANION_WINDOW, COMPANION_VIEW, latest.current);
      }),
      listen<CompanionAction>(COMPANION_ACTION, (e) => {
        if (e.payload === 'hide') {
          void setSetting(COMPANION_ENABLED_KEY, false);
          return;
        }
        const main = getCurrentWindow();
        void main
          .unminimize()
          .then(() => main.show())
          .then(() => main.setFocus())
          .catch(() => {});
        open.current();
      }),
    ];
    return () => {
      for (const stop of stops) void stop.then((f) => f());
    };
  }, []);
}
