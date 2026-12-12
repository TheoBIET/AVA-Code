import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

/**
 * Live: the server tells the console what changed (`/api/admin/events`, `{kind, project}`), and the page on screen
 * fetches its data again, half a second after the last message so a burst costs one fetch.
 */

type Listener = () => void;

let source: EventSource | null = null;
let tick = 0;
let connected = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Opens the stream once signed in; EventSource reconnects by itself when the server comes back. */
export function startLive() {
  if (source) return;
  source = new EventSource('/api/admin/events', { withCredentials: true });
  source.onopen = () => {
    connected = true;
    emit();
  };
  source.onerror = () => {
    connected = false;
    emit();
  };
  source.onmessage = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      tick++;
      emit();
    }, 500);
  };
}

export function stopLive() {
  source?.close();
  source = null;
  connected = false;
  emit();
}

/** A number that grows each time the server says something changed. */
export function useLiveTick(): number {
  return useSyncExternalStore(subscribe, () => tick);
}

/** Whether the live stream is open. */
export function useLiveConnected(): boolean {
  return useSyncExternalStore(subscribe, () => connected);
}

export type Loaded<T> = {
  data: T | null;
  error: string | null;
  /** True on the first load only: later ones keep showing what was there. */
  loading: boolean;
  /** Shown data that belongs to the previous key, while the new one loads. */
  stale: boolean;
  reload: () => void;
};

/**
 * Data for a page: fetched when its key changes, and again, quietly, when the server says something changed.
 * `key` names what is asked (the filters); the old data stays on screen while new data arrives.
 */
export function useData<T>(key: string, fetcher: () => Promise<T>): Loaded<T> {
  const live = useLiveTick();
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null }>({
    key: '',
    data: null,
    error: null,
  });
  const [manual, setManual] = useState(0);
  const latest = useRef(fetcher);
  latest.current = fetcher;

  useEffect(() => {
    let current = true;
    latest.current().then(
      (data) => current && setState({ key, data, error: null }),
      (error: unknown) =>
        current &&
        setState((before) => ({
          key,
          data: before.key === key ? before.data : null,
          error: error instanceof Error ? error.message : String(error),
        })),
    );
    return () => {
      current = false;
    };
  }, [key, live, manual]);

  const reload = useCallback(() => setManual((n) => n + 1), []);
  const fresh = state.key === key;
  return {
    data: state.data,
    error: fresh ? state.error : null,
    loading: state.data === null && state.error === null,
    stale: !fresh && state.data !== null,
    reload,
  };
}
