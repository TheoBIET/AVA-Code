// The frames on screen, by root and frame id, and whether their page is live (its agent said `ready`): captures,
// element selection and the canvas's "is it live" all go through it, so a frame still loading or reloading counts as
// not live, and a capture asked of it waits for it (`whenLive`).
import type { Bridge } from './captures';

type Entry = { bridge: Bridge; live: boolean; waiters: ((bridge: Bridge | null) => void)[] };

const keyOf = (root: string, frameId: string) => `${root}\n${frameId}`;

export class FrameRegistry {
  private entries = new Map<string, Entry>();
  private listeners = new Set<() => void>();
  private changes = 0;

  /** A frame's bridge, and whether its page is live now. */
  set(root: string, frameId: string, bridge: Bridge, live: boolean): void {
    const key = keyOf(root, frameId);
    const old = this.entries.get(key);
    if (old && old.bridge === bridge && old.live === live) return;
    const entry: Entry = { bridge, live, waiters: old && !live ? old.waiters : [] };
    this.entries.set(key, entry);
    if (live && old) for (const w of old.waiters) w(bridge);
    this.changed();
  }

  /** The frame goes from the screen (only if `bridge`, when given, is still the one registered). */
  remove(root: string, frameId: string, bridge?: Bridge): void {
    const key = keyOf(root, frameId);
    const entry = this.entries.get(key);
    if (!entry || (bridge && entry.bridge !== bridge)) return;
    this.entries.delete(key);
    for (const w of entry.waiters) w(null);
    this.changed();
  }

  /** The bridge of the frame when its page is live, else null. */
  live(root: string, frameId: string): Bridge | null {
    const entry = this.entries.get(keyOf(root, frameId));
    return entry?.live ? entry.bridge : null;
  }

  /**
   * Its bridge once its page is live (null if it goes first, or once `signal` gives up: the waiter is then let go);
   * null when the frame is not on screen at all.
   */
  whenLive(root: string, frameId: string, signal?: AbortSignal): Promise<Bridge | null> | null {
    const key = keyOf(root, frameId);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.live) return Promise.resolve(entry.bridge);
    if (signal?.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      const waiter = (bridge: Bridge | null) => {
        signal?.removeEventListener('abort', giveUp);
        resolve(bridge);
      };
      const giveUp = () => {
        // The entry may have been replaced since (a reload): the waiter moved with it.
        const now = this.entries.get(key);
        if (now) now.waiters = now.waiters.filter((w) => w !== waiter);
        resolve(null);
      };
      signal?.addEventListener('abort', giveUp, { once: true });
      entry.waiters.push(waiter);
    });
  }

  /** How many wait for the frame's page to be live. */
  waiting(root: string, frameId: string): number {
    return this.entries.get(keyOf(root, frameId))?.waiters.length ?? 0;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Counts the changes, for `useSyncExternalStore`. */
  version(): number {
    return this.changes;
  }

  private changed() {
    this.changes += 1;
    for (const l of [...this.listeners]) l();
  }
}
