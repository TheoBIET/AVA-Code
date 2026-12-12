import { listen } from '@tauri-apps/api/event';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { api, type Companion, type MemberState, type Pet } from './api';
import { useUserSettingValue } from './appearance';
import { keep, peek } from './cache';
import { native } from './native';
import { optimistic } from './optimistic';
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

export const setCompanionPet = (slug: string) =>
  change(
    (c) => ({ ...c, pet: slug }),
    () => api.setCompanionPet(slug),
    'Couldn’t change the pet',
  );
export const setFavourite = (slug: string, on: boolean) =>
  change(
    (c) => ({ ...c, favourites: on ? [...c.favourites, slug] : c.favourites.filter((f) => f !== slug) }),
    () => api.setFavourite(slug, on),
    on ? 'Couldn’t add the pet to your favourites' : 'Couldn’t remove the pet from your favourites',
  );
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

/**
 * A pet's spritesheet, ready to draw: a blob URL any image, CSS background or WebGL texture can use, and the size of
 * one frame in the sheet's own pixels (8 frames a row; Codex draws them 192 by 208, some sheets are scaled).
 */
export type PetSheet = { url: string; width: number; height: number; frameW: number; frameH: number };

const sheets = new Map<string, Promise<PetSheet>>();

/**
 * A pet's sheet: read once from the backend and shared by every view (overlay, status bar, room). Rejects with the
 * reason it cannot be drawn; a failure is not remembered, the next view asks again.
 */
export function loadPetSheet(slug: string): Promise<PetSheet> {
  let found = sheets.get(slug);
  if (!found) {
    found = readSheet(slug);
    sheets.set(slug, found);
    found.catch(() => sheets.delete(slug));
  }
  return found;
}

async function readSheet(slug: string): Promise<PetSheet> {
  let bytes: ArrayBuffer;
  try {
    bytes = await api.petSprite(slug);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error));
  }
  const head = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
  const type = head[0] === 0x89 && head[1] === 0x50 ? 'image/png' : 'image/webp';
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error('The spritesheet is not an image AVA can read.');
  }
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const frameW = width / SHEET_COLUMNS;
  const frameH = (frameW * FRAME_H) / FRAME_W;
  if (height < frameH) {
    URL.revokeObjectURL(url);
    throw new Error(`The spritesheet is ${width} by ${height}: not 8 frames a row.`);
  }
  return { url, width, height, frameW, frameH };
}

/** A pet's sheet for a view: `sheet` once it is read, `error` (the reason) when it cannot be; both null meanwhile. */
export function usePetSheet(slug: string | null): { sheet: PetSheet | null; error: string | null } {
  const [state, setState] = useState<{ slug: string; sheet: PetSheet | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!slug) return undefined;
    let live = true;
    loadPetSheet(slug).then(
      (sheet) => live && setState({ slug, sheet, error: null }),
      (error: unknown) => live && setState({ slug, sheet: null, error: String(error).replace(/^Error: /, '') }),
    );
    return () => {
      live = false;
    };
  }, [slug]);
  return slug && state?.slug === slug ? state : { sheet: null, error: null };
}

/** Where frame `index` of `anim` is in the sheet, in its own pixels. */
export function petFrame(sheet: PetSheet, anim: PetAnim, index = 0): { x: number; y: number; w: number; h: number } {
  const { row, frames } = ANIMS[anim];
  return { x: (index % frames) * sheet.frameW, y: row * sheet.frameH, w: sheet.frameW, h: sheet.frameH };
}

/** A pet's name, as its catalogue gives it. */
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

// The desktop companion -----------------------------------------------------------------------------------------

/** The companion that is AVA itself, in place of a pet: the default, when no pet is chosen. */
export const AVA_COMPANION = 'ava';

/** The companion shown: the chosen pet, or AVA. */
export function companionSlug(companion: Companion | null): string {
  return companion?.pet ?? AVA_COMPANION;
}

/** A companion's name: AVA, or the pet's. */
export function companionName(pets: Pet[] | null, slug: string): string {
  return slug === AVA_COMPANION ? 'AVA' : petName(pets, slug);
}

/**
 * The desktop companion is a window of its own (`CompanionWindow`) over a screen's whole work area, that only draws:
 * the app's window works out what it shows and sends it there, and the companion sends back what the user asks of it.
 */
export type CompanionView = { slug: string; name: string; anim: PetAnim; size: number };
export type CompanionAction = 'open' | 'hide';
export const COMPANION_VIEW = 'companion-view';
export const COMPANION_READY = 'companion-ready';
export const COMPANION_ACTION = 'companion-action';
/** From the backend: the cursor, anywhere on the companion's screen, in points from its window's top left. */
export const COMPANION_CURSOR = 'companion-cursor';
/** Its window's label (`pets.rs`). */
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
