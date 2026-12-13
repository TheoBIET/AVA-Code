/*
 * Who is drawing where: the agents' batches as they land (`ava://design-canvas` with an author that is not the user), kept for
 * a few seconds so the canvas can flash what they touched, the screens list can mark the screen being edited and the
 * sidebar can dot the session an agent draws in. One subscription for the whole app, so the sidebar knows even while
 * the Design view is closed.
 */
import { useMemo, useSyncExternalStore } from 'react';

import { type DesignChanged, onCanvasState } from './events';
import type { Canvas } from './types';

/** How long a file, a screen or a session counts as being edited after a batch. */
export const ACTIVITY_MS = 5000;
/** How long a touched node's outline shows. */
export const FLASH_MS = 1500;

/** Authors whose batches never flash: the user's own edits and changes found on disk. */
const QUIET = new Set(['you', 'on disk']);

/** The theme colours an author's name picks from: the accent, the states and two data series. */
const PALETTE = [
  'var(--color-accent)',
  'var(--color-success)',
  'var(--color-warning)',
  'var(--color-danger)',
  'var(--color-series-2)',
  'var(--color-series-3)',
];

/** The colour of an author: a stable hash of the name, so Claude is the same colour in every file and session. */
export function authorColor(author: string): string {
  let hash = 2166136261;
  for (const char of author.trim().toLowerCase()) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619) >>> 0;
  }
  return PALETTE[hash % PALETTE.length] ?? 'var(--color-accent)';
}

/** The root of the repository a design file is in (`<root>/.ava/design/canvas.json`); null for any other path. */
export function rootOfFile(file: string): string | null {
  const match = /^(.*)\/\.ava\/design\/canvas\.json$/.exec(file);
  return match ? (match[1] ?? null) : null;
}

export type Presence = { author: string; at: number };

type FileActivity = { author: string; at: number; touched: Map<string, Presence> };

const files = new Map<string, FileActivity>();
const listeners = new Set<() => void>();
let version = 0;

function changed() {
  version += 1;
  for (const listener of listeners) listener();
}

/** Notes that `author`'s batch on `file` touched these nodes, and re-renders the readers when each mark runs out. */
export function recordActivity(file: string, author: string, touched: string[]) {
  const at = Date.now();
  // Files nobody has touched for a while are forgotten, so the map does not grow over a long session.
  for (const [other, old] of files) if (at - old.at > ACTIVITY_MS) files.delete(other);
  const entry = files.get(file) ?? { author, at, touched: new Map<string, Presence>() };
  entry.author = author;
  entry.at = at;
  for (const id of touched) entry.touched.set(id, { author, at });
  files.set(file, entry);
  changed();
  // The outline fades first, then the screen's dot and the session's mark go.
  setTimeout(changed, FLASH_MS + 1);
  setTimeout(changed, ACTIVITY_MS + 1);
}

/** Feeds a state the backend emitted: only the batches of agents count. */
export function ingestState(state: DesignChanged) {
  if (!state.author || QUIET.has(state.author)) return;
  recordActivity(state.file, state.author, state.touched);
}

/** Forgets everything, for tests. */
export function forgetActivity() {
  files.clear();
  changed();
}

/** Whether anything is kept for `file`, expired or not. */
export function hasActivity(file: string): boolean {
  return files.has(file);
}

/** The nodes of `file` an agent touched in the last five seconds. */
export function getTouched(file: string): Map<string, Presence> {
  const now = Date.now();
  const out = new Map<string, Presence>();
  for (const [id, p] of files.get(file)?.touched ?? []) if (now - p.at <= ACTIVITY_MS) out.set(id, p);
  return out;
}

/** An agent's mark on a frame, and whether its outline still flashes. */
export type FramePresence = Presence & { flash: boolean };

/**
 * Who touched each frame: the frames themselves, and the frames of the comments and proofs an agent touched (a reply,
 * a resolve, a proof), so the outline shows where the agent works. The newest mark wins. `flash` is read now: a
 * memoised frame re-renders when it turns false, so its outline fades after `FLASH_MS`.
 */
export function presenceOnFrames(touched: Map<string, Presence>, canvas: Canvas): Map<string, FramePresence> {
  const frameOf = new Map<string, string>();
  for (const page of canvas.pages) for (const f of page.frames) frameOf.set(f.id, f.id);
  for (const c of canvas.comments) frameOf.set(c.id, c.frame);
  for (const p of canvas.proofs) frameOf.set(p.id, p.frame);
  const now = Date.now();
  const out = new Map<string, FramePresence>();
  for (const [id, presence] of touched) {
    const frame = frameOf.get(id);
    if (frame === undefined) continue;
    const before = out.get(frame);
    if (!before || presence.at >= before.at) out.set(frame, { ...presence, flash: now - presence.at < FLASH_MS });
  }
  return out;
}

/** The latest agent batch in the last five seconds on any design file of the repository at `root` (or of any of them). */
export function getActivity(root: string | readonly string[]): Presence | null {
  const roots: readonly string[] = typeof root === 'string' ? [root] : root;
  const now = Date.now();
  let latest: Presence | null = null;
  for (const [file, entry] of files) {
    const at = rootOfFile(file);
    if (at === null || !roots.includes(at) || now - entry.at > ACTIVITY_MS) continue;
    if (!latest || entry.at >= latest.at) latest = { author: entry.author, at: entry.at };
  }
  return latest;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Re-renders with every change to the activity; the version says when. */
function useVersion() {
  return useSyncExternalStore(subscribe, () => version);
}

/**
 * The agent drawing in the repositories at `roots` (a session's worktree, or the project's folder and its
 * repositories), or null.
 */
export function useDesignActivity(roots: readonly string[]): Presence | null {
  const v = useVersion();
  const key = roots.join('\n');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `v` is the cache key: the activity lives outside React.
  return useMemo(() => getActivity(key ? key.split('\n') : []), [key, v]);
}

/** The nodes of `file` an agent touched in the last five seconds, by id. */
export function useTouched(file: string): Map<string, Presence> {
  const v = useVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `v` is the cache key: the activity lives outside React.
  return useMemo(() => getTouched(file), [file, v]);
}

// The single subscription, started once when the app loads this module.
onCanvasState(ingestState);
