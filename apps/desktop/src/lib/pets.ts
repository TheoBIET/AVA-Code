import { listen } from '@tauri-apps/api/event';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { api, type Companion, type MemberState, type Pet } from './api';
import { useUserSettingValue } from './appearance';
import { keep, peek } from './cache';
import { native } from './native';
import type { SessionState } from './sessionActivity';

/**
 * Pets are Codex-format spritesheets: 8 columns of 192x208 frames, one row per animation. The companion (settings,
 * overlay, status bar), the pets of agents and sessions and the room all draw them from here.
 */
export const FRAME_W = 192;
export const FRAME_H = 208;
export const SHEET_COLUMNS = 8;

export type PetAnim =
  | 'idle'
  | 'runningRight'
  | 'runningLeft'
  | 'waving'
  | 'jumping'
  | 'failed'
  | 'waiting'
  | 'running'
  | 'review';

/** Each animation's row in the sheet, its frame count and its length in milliseconds. */
export const ANIMS: Record<PetAnim, { row: number; frames: number; ms: number }> = {
  idle: { row: 0, frames: 6, ms: 1600 },
  runningRight: { row: 1, frames: 8, ms: 800 },
  runningLeft: { row: 2, frames: 8, ms: 800 },
  waving: { row: 3, frames: 4, ms: 900 },
  jumping: { row: 4, frames: 5, ms: 800 },
  failed: { row: 5, frames: 8, ms: 1400 },
  waiting: { row: 6, frames: 6, ms: 1500 },
  running: { row: 7, frames: 6, ms: 900 },
  review: { row: 8, frames: 6, ms: 1500 },
};

/** The companion's mood, as Orca's pet shows it: waiting when an agent needs you, running while one works. */
export function companionMood(
  members: Record<string, MemberState>,
  sessions: ReadonlyMap<string, SessionState>,
): PetAnim {
  const states = Object.values(members);
  if (states.some((s) => s.state === 'blocked' || s.state === 'waiting')) return 'waiting';
  if (states.some((s) => s.state === 'working') || [...sessions.values()].some((s) => s.working)) return 'running';
  if ([...sessions.values()].some((s) => s.news)) return 'review';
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

export const setCompanionPet = (slug: string) => api.setCompanionPet(slug).then(publish);
export const setFavourite = (slug: string, on: boolean) => api.setFavourite(slug, on).then(publish);
export const installPet = (slug: string) =>
  api.petdexInstall(slug).then((c) => {
    reloadInstalledPets();
    return publish(c);
  });

/** The pet of an agent (`member:<id>`) or a session (`session:<path>`): its own, assigned the first time it is asked. */
export function usePetFor(projectId: string, key: string): string | null {
  const state = useCompanion();
  const assigned = state?.assigned[`${projectId}|${key}`] ?? null;
  const own = assigned && state?.favourites.includes(assigned) ? assigned : null;
  const loaded = state !== null;
  useEffect(() => {
    if (loaded && !own) {
      void api
        .petFor(projectId, key)
        .then(() => !native && refreshCompanion())
        .catch(() => {});
    }
  }, [loaded, own, projectId, key]);
  return own;
}

// Spritesheets --------------------------------------------------------------------------------------------------

const sheets = new Map<string, Promise<string | null>>();

/** A pet's spritesheet as a URL an image can use: read once, kept as a blob. `null` while it loads or when it fails. */
export function usePetSprite(slug: string | null): string | null {
  const [state, setState] = useState<{ slug: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!slug) return undefined;
    let live = true;
    let found = sheets.get(slug);
    if (!found) {
      found = sprite(slug);
      sheets.set(slug, found);
      // A failure is not remembered: the next view asks again.
      void found.then((url) => url === null && sheets.delete(slug));
    }
    void found.then((url) => live && setState({ slug, url }));
    return () => {
      live = false;
    };
  }, [slug]);
  return slug && state?.slug === slug ? state.url : null;
}

async function sprite(slug: string): Promise<string | null> {
  try {
    const url = await api.petSprite(slug);
    // A blob for every source: the room's WebGL textures need an image the page may read (a remote one fails on CORS
    // when an <img> or a CSS background loaded it first).
    return URL.createObjectURL(await (await fetch(url, { cache: 'reload' })).blob());
  } catch {
    return null;
  }
}

/** A pet's name for the tooltips. */
export function petName(pets: Pet[] | null, slug: string): string {
  return (
    pets?.find((p) => p.slug === slug)?.displayName ?? slug.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase())
  );
}

let installed: Pet[] | null = peek('pets.installed');
let installedAsked = false;
const installedListeners = new Set<() => void>();

/** Reads the pets installed for Codex again. */
export function reloadInstalledPets() {
  api.petsInstalled().then(
    (list) => {
      installed = keep('pets.installed', list);
      for (const listener of installedListeners) listener();
    },
    () => {},
  );
}

/** The pets installed for Codex: read once, shared by every view, and again when asked. */
export function useInstalledPets(): { pets: Pet[] | null; reload: () => void } {
  const pets = useSyncExternalStore(
    (listener) => {
      installedListeners.add(listener);
      return () => installedListeners.delete(listener);
    },
    () => installed,
  );
  useEffect(() => {
    if (installedAsked) return;
    installedAsked = true;
    reloadInstalledPets();
  }, []);
  return { pets, reload: reloadInstalledPets };
}

/** Asks Settings › Companion to open, from anywhere. */
export const OPEN_COMPANION = 'ava-open-companion';
export const openCompanionSettings = () => window.dispatchEvent(new Event(OPEN_COMPANION));

/** settings.json: `"companion.enabled": false` hides the companion; `"companion.size"` is its height, 64 to 160. */
export const COMPANION_ENABLED_KEY = 'companion.enabled';
export const COMPANION_SIZE_KEY = 'companion.size';
export const COMPANION_SIZES = { min: 64, max: 160, default: 96 };

export function useCompanionSettings(): { enabled: boolean; size: number } {
  const enabled = useUserSettingValue(COMPANION_ENABLED_KEY);
  const size = useUserSettingValue(COMPANION_SIZE_KEY);
  return {
    enabled: enabled !== false,
    size:
      typeof size === 'number'
        ? Math.min(COMPANION_SIZES.max, Math.max(COMPANION_SIZES.min, Math.round(size)))
        : COMPANION_SIZES.default,
  };
}
