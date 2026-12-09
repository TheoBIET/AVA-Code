import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/**
 * Changes on disk in a project's open folder (the backend's watcher, `watch.rs`): agents writing files while AVA is in
 * front. Paths are relative to the folder; `git` says the repository's state moved.
 */
export type FolderChange = { root: string; paths: string[]; git: boolean };

const native = '__TAURI_INTERNALS__' in window;
const listeners = new Set<(change: FolderChange) => void>();
let started = false;

function start() {
  if (started || !native) return;
  started = true;
  void listen<FolderChange>('ava://fs', (event) => {
    for (const listener of listeners) listener(event.payload);
  });
}

/** Calls `onChange` for the changes in the project's open folder; returns the unsubscribe. */
export function watchFolder(projectId: string, onChange: (change: FolderChange) => void): () => void {
  if (!native) return () => {};
  start();
  let root: string | null = null;
  const listener = (change: FolderChange) => {
    if (change.root === root) onChange(change);
  };
  listeners.add(listener);
  void invoke<string>('watch_folder', { projectId }).then(
    (watched) => {
      root = watched;
    },
    () => {},
  );
  return () => listeners.delete(listener);
}
