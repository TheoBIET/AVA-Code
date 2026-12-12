import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useRef } from 'react';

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
  companionName,
  companionSlug,
  useCompanion,
  useCompanionSettings,
  useInstalledPets,
} from '@/lib/pets';
import { useSessionStates } from '@/lib/sessionActivity';
import { useMemberStates } from '@/lib/workforce';

import { Roamer } from '../ava/Roamer';
import { useOverlay } from '../Overlay';

/** The room kept between the companion's feet and the window's bottom: the status bar, and a little air. */
const ABOVE_STATUS_BAR = 34;

/**
 * The companion: AVA (by default) or a pet. It mirrors what the agents do (thinking while one works, hopping when one
 * needs you, happy when one is done), plays when clicked, and can be picked up and dropped: it falls back onto the
 * status bar where it is let go, and walks a few steps now and then. By default it lives in AVA's window; with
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
  const slug = companion ? companionSlug(companion) : null;
  const visible = enabled && slug !== null;
  // Only the app has a desktop to roam; a browser keeps the companion in the page.
  const desktop = native && roam;
  useCompanionTime(slug, visible);

  const name = slug ? companionName(pets, slug) : '';
  const mood = companionMood(members, sessions);
  useDesktopPet(visible && desktop && slug ? { slug, name, anim: mood, size } : null, onOpenSettings);
  if (desktop || !visible || !slug) return null;

  return (
    <Roamer
      key={slug}
      character={{ slug, name }}
      mood={mood}
      size={size}
      stageClassName="fixed inset-0 z-40"
      ground={(stage) => stage.clientHeight - ABOVE_STATUS_BAR}
      start={(_, room) => room - 16}
      storeKey="ava.companion.spot"
      wander
      label={`${name}, your companion`}
      onContextMenu={(e) =>
        openMenu(e, [
          { label: 'Hide', onSelect: () => void setSetting(COMPANION_ENABLED_KEY, false) },
          { label: 'Change companion…', onSelect: onOpenSettings },
          'separator',
          { label: 'Companion settings', onSelect: onOpenSettings },
        ])
      }
    />
  );
}

/**
 * Shows the companion on the desktop while `view` is set and keeps its window up to date; opens the settings or hides it
 * when the pet asks. Nothing in a browser.
 */
function useDesktopPet(view: CompanionView | null, onOpenSettings: () => void) {
  const latest = useRef(view);
  latest.current = view;
  const open = useRef(onOpenSettings);
  open.current = onOpenSettings;
  const shown = view !== null;

  useEffect(() => {
    if (!native) return;
    void api.companionWindow(shown).catch(() => {});
  }, [shown]);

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
