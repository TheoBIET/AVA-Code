import { useCallback, useEffect, useRef, useState } from 'react';

import { api, errorMessage } from './api';

/**
 * A tab of the Code tab: a file (a preview tab, from one click in the explorer, gives way to the next file opened, as
 * in VS Code), a terminal or a browser page. `path` is the tab's key: the file's path, `terminal:…` or `browser-…`
 * (also the browser's webview label).
 */
export type EditorTab = {
  path: string;
  preview: boolean;
  kind?: 'file' | 'terminal' | 'browser' | 'docker';
  title?: string;
  /** A browser tab's address. */
  url?: string;
  /** A terminal's command; none runs the shell. */
  command?: string[] | null;
  /** A terminal's folder, relative to the project's; none is the project's folder. */
  dir?: string | null;
  /** A terminal running an agent (`command` is then its arguments), and the worktree it started in. */
  agent?: string | null;
  workspace?: string | null;
};

export const isFile = (tab: EditorTab | undefined) => tab !== undefined && (tab.kind ?? 'file') === 'file';
export const isFilePath = (path: string) =>
  !path.startsWith('terminal:') && !path.startsWith('browser-') && !path.startsWith('docker:');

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
export function useEditor(projectId: string, workspace: string | null, canRead: boolean) {
  // Files are remembered per worktree; browser tabs per project; terminals end with the app.
  const key = `ava.editor.${projectId}${workspace ? `:${workspace}` : ''}`;
  const [tabs, setTabs] = useState<EditorTab[]>(() => [...stored(key).tabs, ...storedBrowsers(projectId)]);
  const [active, setActive] = useState<string | null>(() => stored(key).active);
  const [buffers, setBuffers] = useState<Map<string, Buffer>>(new Map());
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loaded = useRef(new Set<string>());
  const buffersRef = useRef(buffers);
  buffersRef.current = buffers;

  // Another worktree: its own files, the same terminals and browser tabs.
  const shownKey = useRef(key);
  useEffect(() => {
    if (shownKey.current === key) return;
    shownKey.current = key;
    const next = stored(key);
    loaded.current.clear();
    setBuffers(new Map());
    setTabs((list) => [...next.tabs, ...list.filter((t) => !isFile(t))]);
    setActive(next.active);
  }, [key]);

  useEffect(() => {
    if (shownKey.current !== key) return;
    const files = tabs.filter(isFile).map((t) => ({ path: t.path, preview: false }));
    localStorage.setItem(key, JSON.stringify({ tabs: files, active: active && isFilePath(active) ? active : null }));
    const browsers = tabs
      .filter((t) => t.kind === 'browser')
      .map((t) => ({ path: t.path, url: t.url, title: t.title }));
    localStorage.setItem(`ava.browsers.${projectId}`, JSON.stringify(browsers));
  }, [key, projectId, tabs, active]);

  const update = useCallback((path: string, change: Partial<Buffer>) => {
    setBuffers((map) => {
      const before = map.get(path) ?? empty();
      return new Map(map).set(path, { ...before, ...change });
    });
  }, []);

  const read = useCallback(
    async (path: string) => {
      if (!canRead || !isFilePath(path)) return;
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
    for (const tab of tabs) if (isFile(tab) && !loaded.current.has(tab.path)) void read(tab.path);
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
      const preview = list.findIndex((t) => isFile(t) && t.preview && !dirty(buffersRef.current.get(t.path)));
      if (preview >= 0) return list.map((t, i) => (i === preview ? tab : t));
      return [...list, tab];
    });
    setActive(path);
    if (options.line) {
      setReveal({ line: options.line, column: options.column ?? 1, length: options.length, at: Date.now() });
    }
  }, []);

  /** A terminal in the current folder: the shell, or `command` (docker logs -f, say). */
  const openTerminal = useCallback(
    (
      command: string[] | null = null,
      title = 'Terminal',
      dir: string | null = null,
      agent: string | null = null,
      inWorkspace: string | null = null,
    ) => {
      const path = `terminal:${crypto.randomUUID()}`;
      setTabs((list) => [
        ...list,
        { path, preview: false, kind: 'terminal', title, command, dir, agent, workspace: inWorkspace },
      ]);
      setActive(path);
      return path;
    },
    [],
  );

  const openBrowser = useCallback((url: string, title?: string) => {
    const path = `browser-${crypto.randomUUID().slice(0, 8)}`;
    setTabs((list) => [...list, { path, preview: false, kind: 'browser', url, title: title ?? url }]);
    setActive(path);
    return path;
  }, []);

  /** The project's Docker dashboard, once. */
  const openDocker = useCallback(() => {
    const path = 'docker:dashboard';
    setTabs((list) =>
      list.some((t) => t.path === path) ? list : [...list, { path, preview: false, kind: 'docker', title: 'Docker' }],
    );
    setActive(path);
  }, []);

  /** A terminal's or a browser page's title, a page's address. */
  const describe = useCallback((path: string, info: Pick<EditorTab, 'title' | 'url'>) => {
    setTabs((list) =>
      list.map((t) =>
        t.path === path && (t.title !== (info.title ?? t.title) || t.url !== (info.url ?? t.url))
          ? { ...t, ...info }
          : t,
      ),
    );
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
    setTabs((list) =>
      list.filter((t) => t.path === path || t.kind === 'terminal' || dirty(buffersRef.current.get(t.path))),
    );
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
    openTerminal,
    openBrowser,
    openDocker,
    describe,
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

function storedBrowsers(projectId: string): EditorTab[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(`ava.browsers.${projectId}`) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value.flatMap((t: unknown) =>
      typeof t === 'object' &&
      t !== null &&
      'path' in t &&
      typeof t.path === 'string' &&
      t.path.startsWith('browser-') &&
      'url' in t &&
      typeof t.url === 'string'
        ? [
            {
              path: t.path,
              preview: false,
              kind: 'browser' as const,
              url: t.url,
              title: 'title' in t && typeof t.title === 'string' ? t.title : t.url,
            },
          ]
        : [],
    );
  } catch {
    return [];
  }
}

function stored(key: string): { tabs: EditorTab[]; active: string | null } {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof value !== 'object' || value === null) return { tabs: [], active: null };
    const tabs = 'tabs' in value && Array.isArray(value.tabs) ? value.tabs : [];
    const active = 'active' in value && typeof value.active === 'string' ? value.active : null;
    return {
      tabs: tabs.flatMap((t: unknown) =>
        typeof t === 'object' && t !== null && 'path' in t && typeof t.path === 'string' && isFilePath(t.path)
          ? [{ path: t.path, preview: false }]
          : [],
      ),
      active,
    };
  } catch {
    return { tabs: [], active: null };
  }
}
