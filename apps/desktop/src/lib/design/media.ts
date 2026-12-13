// The design's images as the canvas shows them (`data:` URLs from `designMediaUrl`): frames' thumbnails and image
// references, read once per session and replaced when a new thumbnail is saved.
import { useEffect, useSyncExternalStore } from 'react';

import { api } from '../api';

/** By project, root and file below it; null when the file is not there (yet). */
const urls = new Map<string, string | null>();
const asked = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

const keyOf = (projectId: string, root: string, file: string) => `${projectId}\n${root}\n${file}`;

function changed() {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Keeps the image just saved, so the canvas shows it without reading it back. */
export function putMedia(projectId: string, root: string, file: string, url: string) {
  urls.set(keyOf(projectId, root, file), url);
  changed();
}

/** A design image of `root` as a URL: undefined while it is read, null when there is none. */
export function useMediaUrl(projectId: string, root: string, file: string | null): string | null | undefined {
  useSyncExternalStore(subscribe, () => version);
  const key = file === null ? null : keyOf(projectId, root, file);
  useEffect(() => {
    if (key === null || file === null || urls.has(key) || asked.has(key)) return;
    asked.add(key);
    api.designMediaUrl(projectId, file).then(
      (url) => {
        asked.delete(key);
        urls.set(key, url);
        changed();
      },
      () => {
        asked.delete(key);
        urls.set(key, null);
        changed();
      },
    );
  }, [key, file, projectId]);
  if (key === null) return null;
  return urls.has(key) ? (urls.get(key) ?? null) : undefined;
}
