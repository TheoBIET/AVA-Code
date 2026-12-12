import { listen } from '@tauri-apps/api/event';
import { useSyncExternalStore } from 'react';

import { api, type AvaLook, type Companion, type MemberState } from './api';
import { useAppearance, useUserSettingValue } from './appearance';
import { avaRecipeOf, knownLook, lookOf } from './avaIcon';
import type { AvaState } from './avaState';
import { keep, peek } from './cache';
import { native } from './native';
import { optimistic } from './optimistic';
import type { SessionState } from './sessionActivity';

/** The companion's mood: waiting when an agent needs you, coding while one works, happy when one has news. */
export function companionMood(
  members: Record<string, MemberState>,
  sessions: ReadonlyMap<string, SessionState>,
): AvaState {
  const states = Object.values(members);
  if (states.some((s) => s.state === 'blocked' || s.state === 'waiting')) return 'waiting';
  if (states.some((s) => s.state === 'working') || [...sessions.values()].some((s) => s.working)) return 'thinking';
  if ([...sessions.values()].some((s) => s.news)) return 'happy';
  return 'idle';
}

// The companion's state, shared by every view. -------------------------------------------------------------------

let companion: Companion | null = peek('companion');
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;

function publish(next: Companion): Companion {
  companion = keep('companion', next);
  for (const listener of listeners) listener();
  return next;
}

/** Reads the companion again. */
export function refreshCompanion() {
  api.companionState().then(publish, () => {});
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    refreshCompanion();
    if (native) {
      const off = listen<Companion>('companion-changed', (e) => publish(e.payload));
      stop = () => void off.then((f) => f());
    }
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stop?.();
      stop = null;
    }
  };
}

export function useCompanion(): Companion | null {
  return useSyncExternalStore(subscribe, () => companion);
}

/** A change to the companion, shown at once; a failure puts it back and says why. */
function change(guess: (c: Companion) => Companion, call: () => Promise<Companion>, error: string) {
  const before = companion;
  return optimistic({
    apply: () => before && publish(guess(before)),
    call,
    commit: publish,
    rollback: () => before && publish(before),
    error,
  });
}

/** Gives the companion an AVA of its own; null follows the app icon again. */
export const setCompanionAva = (ava: AvaLook | null) =>
  change(
    (c) => ({ ...c, ava }),
    () => api.setCompanionAva(ava),
    'Couldn’t change the companion',
  );

/** The AVA the companion is drawn from: its own, else the app icon's. */
export function useCompanionLook(): AvaLook {
  const companion = useCompanion();
  const [appearance] = useAppearance();
  return knownLook(companion?.ava) ?? lookOf(avaRecipeOf(appearance.appIcon));
}

// The desktop companion -----------------------------------------------------------------------------------------

/**
 * The desktop companion is a window of its own (`CompanionWindow`) over a screen's whole work area, that only draws:
 * the app's window works out what it shows and sends it there, and the companion sends back what the user asks of it.
 */
export type CompanionView = { look: AvaLook; state: AvaState; size: number };
export type CompanionAction = 'open' | 'hide';
export const COMPANION_VIEW = 'companion-view';
export const COMPANION_READY = 'companion-ready';
export const COMPANION_ACTION = 'companion-action';
/** From the backend: the cursor, anywhere on the companion's screen, in points from its window's top left. */
export const COMPANION_CURSOR = 'companion-cursor';
/** Its window's label (`companion.rs`). */
export const COMPANION_WINDOW = 'companion';

/** Asks Settings › Companion to open, from anywhere. */
export const OPEN_COMPANION = 'ava-open-companion';
export const openCompanionSettings = () => window.dispatchEvent(new Event(OPEN_COMPANION));

/**
 * settings.json: `"companion.enabled": false` hides the companion; `"companion.size"` is its height, 64 to 160;
 * `"companion.roam": true` lets it out of AVA's window onto the desktop.
 */
export const COMPANION_ENABLED_KEY = 'companion.enabled';
export const COMPANION_SIZE_KEY = 'companion.size';
export const COMPANION_ROAM_KEY = 'companion.roam';
export const COMPANION_SIZES = { min: 64, max: 160, default: 96 };

export function useCompanionSettings(): { enabled: boolean; size: number; roam: boolean } {
  const enabled = useUserSettingValue(COMPANION_ENABLED_KEY);
  const size = useUserSettingValue(COMPANION_SIZE_KEY);
  const roam = useUserSettingValue(COMPANION_ROAM_KEY);
  return {
    enabled: enabled !== false,
    roam: roam === true,
    size:
      typeof size === 'number'
        ? Math.min(COMPANION_SIZES.max, Math.max(COMPANION_SIZES.min, Math.round(size)))
        : COMPANION_SIZES.default,
  };
}
