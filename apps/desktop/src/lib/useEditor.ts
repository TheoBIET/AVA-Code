import { useCallback, useEffect, useRef, useState } from 'react';

import { api, errorMessage } from './api';

/** An open file. A preview tab (one click in the explorer) gives way to the next file opened, as in VS Code. */
export type EditorTab = { path: string; preview: boolean };

export type Buffer = {
  /** What the editor holds. */
  text: string | null;
  /** What the disk holds, as last read or saved. */
  saved: string | null;
  loading: boolean;
  error: string | null;
  binary: boolean;
  tooLarge: boolean;
};

export type Reveal = { line: number; column: number; length?: number; at: number };

export type OpenOptions = { pin?: boolean; line?: number; column?: number; length?: number };

export type Editor = ReturnType<typeof useEditor>;

/**
 * The Code tab's open files, for one project: tabs, their text, unsaved changes, saving. The list is remembered per
 * project; files are read again when AVA comes back to the front, unless they have unsaved changes.
 */
export function useEditor(projectId: string, canRead: boolean) {
  const key = `ava.editor.${projectId}`;
  const [tabs, setTabs] = useState<EditorTab[]>(() => stored(key).tabs);
  const [active, setActive] = useState<string | null>(() => stored(key).active);
  const [buffers, setBuffers] = useState<Map<string, Buffer>>(new Map());
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loaded = useRef(new Set<string>());
  const buffersRef = useRef(buffers);
  buffersRef.current = buffers;

  useEffect(() => {
    localStorage.setItem(key, JSON.stringify({ tabs: tabs.map((t) => ({ ...t, preview: false })), active }));
  }, [key, tabs, active]);

  const update = useCallback((path: string, change: Partial<Buffer>) => {
    setBuffers((map) => {
      const before = map.get(path) ?? empty();
      return new Map(map).set(path, { ...before, ...change });
    });
  }, []);

  const read = useCallback(
    async (path: string) => {
      if (!canRead) return;
      loaded.current.add(path);
      if (!buffersRef.current.has(path)) update(path, { loading: true });
      try {
        const file = await api.readFile(projectId, path);
        const current = buffersRef.current.get(path);
        // Unsaved changes win over the disk.
        if (current && current.text !== current.saved && current.text !== null) {
          update(path, { saved: file.text, loading: false });
          return;
        }
        update(path, {
          text: file.text,
          saved: file.text,
          loading: false,
          error: null,
          binary: file.binary,
          tooLarge: file.tooLarge,
        });
      } catch (e) {
        update(path, { loading: false, error: errorMessage(e) });
      }
    },
    [projectId, canRead, update],
  );

  // The tabs remembered from last time.
  useEffect(() => {
    for (const tab of tabs) if (!loaded.current.has(tab.path)) void read(tab.path);
  }, [tabs, read]);

  useEffect(() => {
    const onFocus = () => {
      for (const path of loaded.current) void read(path);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [read]);

  const open = useCallback((path: string, options: OpenOptions = {}) => {
    setTabs((list) => {
      const at = list.findIndex((t) => t.path === path);
      if (at >= 0) {
        return options.pin ? list.map((t, i) => (i === at ? { ...t, preview: false } : t)) : list;
      }
      const tab = { path, preview: !options.pin };
      // The preview tab gives way, unless it has unsaved changes.
      const preview = list.findIndex((t) => t.preview && !dirty(buffersRef.current.get(t.path)));
      if (preview >= 0) return list.map((t, i) => (i === preview ? tab : t));
      return [...list, tab];
    });
    setActive(path);
    if (options.line) {
      setReveal({ line: options.line, column: options.column ?? 1, length: options.length, at: Date.now() });
    }
  }, []);

  const pin = useCallback((path: string) => {
    setTabs((list) => list.map((t) => (t.path === path ? { ...t, preview: false } : t)));
  }, []);

  const close = useCallback((path: string) => {
    setTabs((list) => {
      const at = list.findIndex((t) => t.path === path);
      const next = list.filter((t) => t.path !== path);
      setActive((current) => (current === path ? (next[Math.min(at, next.length - 1)]?.path ?? null) : current));
      return next;
    });
    loaded.current.delete(path);
    setBuffers((map) => {
      const next = new Map(map);
      next.delete(path);
      return next;
    });
  }, []);

  const closeOthers = useCallback((path: string) => {
    setTabs((list) => list.filter((t) => t.path === path || dirty(buffersRef.current.get(t.path))));
    setActive(path);
  }, []);

  const edit = useCallback(
    (path: string, text: string) => {
      const buffer = buffersRef.current.get(path);
      if (buffer?.text === text) return;
      update(path, { text });
      // Typing in a preview keeps it, as VS Code does.
      if (buffer && text !== buffer.saved) pin(path);
    },
    [update, pin],
  );

  const save = useCallback(
    async (path: string) => {
      const buffer = buffersRef.current.get(path);
      if (!buffer || buffer.text === null || buffer.text === buffer.saved) return;
      const text = buffer.text;
      try {
        await api.writeFile(projectId, path, text);
        update(path, { saved: text });
        setError(null);
      } catch (e) {
        setError(errorMessage(e));
      }
    },
    [projectId, update],
  );

  const cycle = useCallback(
    (step: number) => {
      if (tabs.length === 0) return;
      const at = tabs.findIndex((t) => t.path === active);
      setActive(tabs[(at + step + tabs.length) % tabs.length]?.path ?? null);
    },
    [tabs, active],
  );

  return {
    tabs,
    active,
    buffers,
    reveal,
    error,
    dismissError: () => setError(null),
    setActive,
    open,
    pin,
    close,
    closeOthers,
    edit,
    save,
    cycle,
  };
}

export function dirty(buffer: Buffer | undefined): boolean {
  return Boolean(buffer && buffer.text !== null && buffer.saved !== null && buffer.text !== buffer.saved);
}

function empty(): Buffer {
  return { text: null, saved: null, loading: false, error: null, binary: false, tooLarge: false };
}

function stored(key: string): { tabs: EditorTab[]; active: string | null } {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof value !== 'object' || value === null) return { tabs: [], active: null };
    const tabs = 'tabs' in value && Array.isArray(value.tabs) ? value.tabs : [];
    const active = 'active' in value && typeof value.active === 'string' ? value.active : null;
    return {
      tabs: tabs.flatMap((t: unknown) =>
        typeof t === 'object' && t !== null && 'path' in t && typeof t.path === 'string'
          ? [{ path: t.path, preview: false }]
          : [],
      ),
      active,
    };
  } catch {
    return { tabs: [], active: null };
  }
}
