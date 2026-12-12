import { invoke } from '@tauri-apps/api/core';

import { logFailure } from './api';

/**
 * Unsaved files across every open project, so quitting AVA asks first. Each project's editor reports its own; the
 * backend only holds the quit back while some exist (`set_unsaved`), and lets it through with `quit_app`.
 */
type Source = {
  /** The project's name, for the dialog. */
  name: string;
  unsaved: () => string[];
  saveAll: () => Promise<boolean>;
  discardAll: () => void;
};

const sources = new Map<string, Source>();
const native = '__TAURI_INTERNALS__' in window;
let told = false;

export function reportUnsaved(id: string, source: Source | null) {
  if (source) sources.set(id, source);
  else sources.delete(id);
  const any = [...sources.values()].some((s) => s.unsaved().length > 0);
  if (any !== told && native)
    void invoke('set_unsaved', { unsaved: any }).catch(logFailure('Couldn’t tell the backend about unsaved files'));
  told = any;
}

/** The unsaved files of every project: how many, and in which projects. */
export function unsavedEverywhere(): { count: number; projects: string[] } {
  const withFiles = [...sources.values()].filter((s) => s.unsaved().length > 0);
  return { count: withFiles.reduce((n, s) => n + s.unsaved().length, 0), projects: withFiles.map((s) => s.name) };
}

export async function saveEverywhere(): Promise<boolean> {
  const results = await Promise.all([...sources.values()].map((s) => s.saveAll()));
  return results.every(Boolean);
}

export function discardEverywhere() {
  for (const source of sources.values()) source.discardAll();
}

/** Quits AVA for good: nothing is held back any more. */
export function quitApp() {
  if (native) void invoke('quit_app');
}
