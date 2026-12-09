import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { relaunch } from '@tauri-apps/plugin-process';

import { api } from './api';
import { markUpdateRestart } from './resume';

/** Release builds update; `pnpm dev` and the browser preview never do. */
export const canUpdate = !import.meta.env.DEV && isTauri();

export const version = import.meta.env.VITE_APP_VERSION;

/** settings.json: `"updates.onLaunch": false` stops the check at launch (the status bar still offers updates). */
export const ON_LAUNCH_KEY = 'updates.onLaunch';

export async function updateOnLaunch(): Promise<boolean> {
  try {
    const file = await api.settingsFile();
    return file.values[ON_LAUNCH_KEY] !== false;
  } catch {
    return true;
  }
}

/**
 * settings.json: `"updates.channel"`. Stable: the releases cut from `main`. Release candidate: the `-rc.N` versions
 * before a stable one. Experimental: the pre-releases cut from the `experimental` branch, and anything newer. Develop:
 * the builds of one branch, `"updates.branch"`, made on demand.
 */
export const CHANNEL_KEY = 'updates.channel';
export const BRANCH_KEY = 'updates.branch';

export const UPDATE_CHANNELS = ['stable', 'rc', 'experimental', 'develop'] as const;

export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

export function updateChannel(value: unknown): UpdateChannel {
  return UPDATE_CHANNELS.find((c) => c === value) ?? 'stable';
}

/** A newer version, found on the channel. */
export type Update = { version: string; body: string | null };

/** A newer version on the channel set in settings.json, or `null`. */
export async function check(): Promise<Update | null> {
  let channel: UpdateChannel = 'stable';
  let branch: string | null = null;
  try {
    const { values } = await api.settingsFile();
    channel = updateChannel(values[CHANNEL_KEY]);
    branch = typeof values[BRANCH_KEY] === 'string' ? values[BRANCH_KEY] : null;
  } catch {
    // The stable channel.
  }
  return invoke<Update | null>('update_check', { channel, branch });
}

type Download =
  | { event: 'started'; data: { contentLength: number | null } }
  | { event: 'progress'; data: { chunkLength: number } }
  | { event: 'finished' };

const WHATS_NEW = 'ava.whatsNew';

export type WhatsNew = { version: string; notes: string };

/** Downloads, checks the signature, installs, then restarts; the notes show once the new version opens. */
export async function install(update: Update, onProgress: (done: number, total: number | null) => void) {
  let done = 0;
  let total: number | null = null;
  const onEvent = new Channel<Download>();
  onEvent.onmessage = (event) => {
    if (event.event === 'started') total = event.data.contentLength;
    if (event.event === 'progress') done += event.data.chunkLength;
    onProgress(done, total);
  };
  await invoke('update_install', { onEvent });
  const next: WhatsNew = { version: update.version, notes: update.body ?? '' };
  localStorage.setItem(WHATS_NEW, JSON.stringify(next));
  markUpdateRestart(update.version);
  await relaunch();
}

/** The notes of the version just installed, once. */
export function takeWhatsNew(): WhatsNew | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(WHATS_NEW) ?? 'null');
    if (typeof value !== 'object' || value === null) return null;
    if (!('version' in value) || value.version !== version) return null;
    localStorage.removeItem(WHATS_NEW);
    const notes = 'notes' in value && typeof value.notes === 'string' ? value.notes : '';
    return { version, notes };
  } catch {
    return null;
  }
}
