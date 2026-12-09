import { isTauri } from '@tauri-apps/api/core';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';

import { api } from './api';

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

export { check, type Update };

const WHATS_NEW = 'ava.whatsNew';

export type WhatsNew = { version: string; notes: string };

/** Downloads, checks the signature, installs, then restarts; the notes show once the new version opens. */
export async function install(update: Update, onProgress: (done: number, total: number | null) => void) {
  let done = 0;
  let total: number | null = null;
  await update.downloadAndInstall((event) => {
    if (event.event === 'Started') total = event.data.contentLength ?? null;
    if (event.event === 'Progress') done += event.data.chunkLength;
    onProgress(done, total);
  });
  const next: WhatsNew = { version: update.version, notes: update.body ?? '' };
  localStorage.setItem(WHATS_NEW, JSON.stringify(next));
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
