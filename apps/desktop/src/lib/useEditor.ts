import { useCallback, useEffect, useRef, useState } from 'react';

import { api, type Encoding, type Eol, errorMessage } from './api';
import { keyLabel } from './platform';

/**
 * A tab of the Code tab: a file (a preview tab, from one click in the explorer, gives way to the next file opened, as
 * in VS Code), a terminal or a browser page. `path` is the tab's key: the file's path, `terminal:…` or `browser-…`
 * (also the browser's webview label).
 */
export type EditorTab = {
  path: string;
  preview: boolean;
  kind?:
    | 'file'
    | 'terminal'
    | 'chat'
    | 'browser'
    | 'docker'
    | 'simulator'
    | 'diff'
    | 'changes'
    | 'outside'
    | 'merge'
    | 'compare';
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
  /** An agent's conversation id, to resume that one after a crash (Claude Code takes it at launch, Codex's is found). */
  conversation?: string | null;
  /** When an agent tab opened (ISO), to find the conversation Codex started. */
  started?: string | null;
  /** The team member the agent runs as. */
  member?: string | null;
  /** The agent's account, when not the project's or the active one (a handover after a usage limit). */
  account?: string | null;
  /** A terminal running the design server (`design-server-run`): the backend reads its output. */
  designServer?: boolean;
  /** A chat resumes its conversation even before it has said anything (it began in a terminal, or was cut off). */
  resume?: boolean;
  /** A chat's first message, sent once it is ready (the resume note), and a note shown first. */
  prompt?: string | null;
  notice?: string | null;
  /** A diff Claude Code opened: the file (relative, or absolute outside the project) and its proposed text. */
  file?: string;
  proposed?: string;
  /** Two files compared (`compare`): the left one; `file` is the right one, edited in place. */
  against?: string;
  /** A file outside the project's folder (`outside`, `file` its absolute path): the chat whose agent opened it. */
  chat?: string;
  /** A git diff (`changes`): the staged changes against HEAD, else the working tree's against the index. */
  staged?: boolean;
  /** A git diff of one commit (`changes`): its hash, the file's path before it when renamed, and its subject. */
  commit?: string;
  from?: string | null;
  subject?: string;
  /** Pinned: first in its group, never closed with the others. */
  pinned?: boolean;
  /**
   * The session (worktree) a page or a diff belongs to; null is the project's folder. A terminal's is `workspace`, a
   * file's the worktree whose list it is in.
   */
  session?: string | null;
};

/** Tabs that go with the session they were opened in when another is chosen; the others are made again on demand. */
const KEPT_KINDS = new Set(['terminal', 'chat', 'browser', 'diff', 'outside']);

export const isFile = (tab: EditorTab | undefined) => tab !== undefined && (tab.kind ?? 'file') === 'file';
export const isFilePath = (path: string) =>
  !path.startsWith('terminal:') &&
  !path.startsWith('chat:') &&
  !path.startsWith('browser-') &&
  !path.startsWith('docker:') &&
  !path.startsWith('simulator-') &&
  !path.startsWith('diff:') &&
  !path.startsWith('changes:') &&
  !path.startsWith('staged:') &&
  !path.startsWith('commit:') &&
  !path.startsWith('merge:') &&
  !path.startsWith('compare:') &&
  !path.startsWith('outside:');

/** The file a working tree diff, the merge editor or a comparison edits: its text is that file's buffer. */
export const editsFile = (tab: EditorTab) =>
  (tab.kind === 'changes' && !tab.staged && !tab.commit) || tab.kind === 'merge' || tab.kind === 'compare'
    ? (tab.file ?? null)
    : null;

export type Buffer = {
  /** What the editor holds. */
  text: string | null;
  /** What the disk holds, as last read or saved. */
  saved: string | null;
  loading: boolean;
  error: string | null;
  binary: boolean;
  tooLarge: boolean;
  /** How the file is stored, as read; changed from the status bar, it applies at the next save. */
  encoding: Encoding | null;
  eol: Eol | null;
  /** The encoding or the line endings changed since the last save. */
  reformatted: boolean;
  /** The file changed on disk while it had unsaved changes here: saving asks first. */
  conflict: boolean;
  /** The file is gone from the disk. */
  deleted: boolean;
  /** A large file being typed in: `text` is behind the editor until a pause (`editLater`). */
  typing: boolean;
  /** The file as last read, so reading it again costs nothing while it has not moved (`FileContent.stamp`). */
  stamp: string | null;
};

export type Reveal = { line: number; column: number; length?: number; at: number };

export type OpenOptions = { pin?: boolean; line?: number; column?: number; length?: number };

export type Editor = ReturnType<typeof useEditor>;

/** A group of the split editor: its own tabs (paths into `tabs`) and the one on screen. */
export type EditorGroup = { id: string; paths: string[]; active: string | null };

/** How two groups sit: side by side or one above the other. Three are side by side, four a grid. */
export type SplitDirection = 'columns' | 'rows';

export const MAX_GROUPS = 4;

/** A file dragged from the explorer onto the editor: its path, relative to the folder. */
export const FILE_DRAG = 'application/x-ava-file';

type Layout = { tabs: EditorTab[]; groups: EditorGroup[]; focus: number; direction: SplitDirection };

/**
 * The Code tab's open files, for one project: tabs, their text, unsaved changes, saving, and the groups of the split
 * editor (each with its tabs; a file can show in several, a terminal or a page in one). The list is remembered per
 * project; files are read again when AVA comes back to the front, unless they have unsaved changes.
 */
export function useEditor(projectId: string, workspace: string | null, canRead: boolean, home: string | null = null) {
  // Each session (the project's folder, or a worktree) has its own tabs, as in Orca: files are remembered per worktree,
  // pages per project with their session; terminals end with the app. Another session's terminals keep running,
  // hidden.
  const key = `ava.editor.${projectId}${workspace ? `:${workspace}` : ''}`;
  const session = workspace === home ? null : workspace;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const homeRef = useRef(home);
  homeRef.current = home;
  const [layout, setLayout] = useState<Layout>(() => {
    const saved = stored(key);
    const tabs = [...saved.tabs, ...storedBrowsers(projectId)];
    const here = tabs.filter((t) => belongs(t, session, home));
    return { tabs, ...arranged(here, saved), focus: 0 };
  });
  const { tabs, groups, focus, direction } = layout;
  const active = groups[focus]?.active ?? null;
  const [buffers, setBuffers] = useState<Map<string, Buffer>>(new Map());
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loaded = useRef(new Set<string>());
  const buffersRef = useRef(buffers);
  buffersRef.current = buffers;
  const keyRef = useRef(key);
  keyRef.current = key;
  // Unsaved text is written down as it is typed (a moment after), so a crash, an update or another worktree loses none.
  const keeping = useRef(new Map<string, number>());
  const keep = useCallback((path: string, text: string | null) => {
    window.clearTimeout(keeping.current.get(path));
    const where = keyRef.current;
    const write = () => rememberUnsaved(where, path, text);
    if (text === null) write();
    else keeping.current.set(path, window.setTimeout(write, 400));
  }, []);

  // Another session: its own tabs and groups, as it was left. The one left keeps its terminals, pages and diffs, hidden.
  const shownKey = useRef(key);
  const shownSession = useRef(session);
  const parked = useRef(new Map<string, Pick<Layout, 'groups' | 'focus' | 'direction'>>());
  useEffect(() => {
    if (shownKey.current === key) return;
    const left = shownSession.current;
    shownKey.current = key;
    shownSession.current = session;
    const next = stored(key);
    loaded.current.clear();
    setBuffers(new Map());
    setLayout((l) => {
      parked.current.set(left ?? '', { groups: l.groups, focus: l.focus, direction: l.direction });
      // The tabs of every session but files: those come from the new session's list.
      const kept = l.tabs.filter((t) => {
        if (isFile(t)) return false;
        return KEPT_KINDS.has(t.kind ?? '') || !belongs(t, left, home);
      });
      const tabs = [...next.tabs, ...kept];
      const here = tabs.filter((t) => belongs(t, session, home));
      const back = parked.current.get(session ?? '');
      return { tabs, ...shownFor(here, back, next) };
    });
  }, [key, session, home]);

  useEffect(() => {
    if (shownKey.current !== key) return;
    const files = tabs.filter(isFile).map((t) => ({ path: t.path, preview: false, pinned: t.pinned ?? false }));
    // The groups too, with what they show that outlives the app: files and pages.
    const kept = (p: string | null) => p !== null && (isFilePath(p) || p.startsWith('browser-'));
    const shape = groups.map((g) => ({ paths: g.paths.filter(kept), active: kept(g.active) ? g.active : null }));
    localStorage.setItem(
      key,
      JSON.stringify({ tabs: files, active: active && isFilePath(active) ? active : null, groups: shape, direction }),
    );
    const browsers = tabs
      .filter((t) => t.kind === 'browser')
      .map((t) => ({ path: t.path, url: t.url, title: t.title, session: t.session ?? null }));
    localStorage.setItem(`ava.browsers.${projectId}`, JSON.stringify(browsers));
  }, [key, projectId, tabs, active, groups, direction]);

  // A tab no group shows any more: its text goes.
  useEffect(() => {
    const open = new Set(tabs.flatMap((t) => [t.path, editsFile(t) ?? []].flat()));
    const gone = [...loaded.current].filter((p) => !open.has(p));
    if (gone.length === 0) return;
    for (const path of gone) loaded.current.delete(path);
    setBuffers((map) => {
      const next = new Map(map);
      for (const path of gone) next.delete(path);
      return next;
    });
  }, [tabs]);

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
        const before = buffersRef.current.get(path);
        // Read again as AVA comes back to the front: a file that did not move is not sent again.
        const file = await api.rereadFile(projectId, path, before?.deleted ? null : (before?.stamp ?? null));
        if (file === null) return;
        const current = buffersRef.current.get(path);
        // Unsaved changes win over the disk.
        if (current && (current.text !== current.saved || current.typing) && current.text !== null) {
          const conflict = current.conflict || (current.saved !== null && file.text !== current.saved);
          update(path, { saved: file.text, loading: false, conflict, deleted: false, stamp: file.stamp });
          return;
        }
        // Unsaved changes from before AVA stopped, or from before switching worktree, come back.
        const kept = unsavedOf(keyRef.current)[path];
        update(path, {
          text: kept !== undefined && file.text !== null ? kept : file.text,
          saved: file.text,
          loading: false,
          error: null,
          binary: file.binary,
          tooLarge: file.tooLarge,
          encoding: file.encoding,
          eol: file.eol,
          reformatted: false,
          conflict: false,
          deleted: false,
          stamp: file.stamp,
        });
      } catch (e) {
        const message = errorMessage(e);
        // Gone from the disk: an open file keeps its text, marked as deleted.
        if (/os error 2\b/.test(message) && buffersRef.current.get(path)?.text != null) {
          update(path, { loading: false, deleted: true });
        } else {
          update(path, { loading: false, error: message });
        }
      }
    },
    [projectId, canRead, update],
  );

  // The tabs remembered from last time.
  useEffect(() => {
    for (const tab of tabs) {
      const path = isFile(tab) ? tab.path : editsFile(tab);
      if (path && !loaded.current.has(path)) void read(path);
    }
  }, [tabs, read]);

  useEffect(() => {
    const onFocus = () => {
      for (const path of loaded.current) void read(path);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [read]);

  const open = useCallback((path: string, options: OpenOptions = {}) => {
    setLayout((l) => {
      const g = l.groups[l.focus];
      if (!g) return l;
      let { tabs: list } = l;
      let paths = g.paths;
      if (list.some((t) => t.path === path)) {
        if (options.pin) list = list.map((t) => (t.path === path ? { ...t, preview: false } : t));
        if (!paths.includes(path)) paths = [...paths, path];
      } else {
        const tab = { path, preview: !options.pin };
        // The group's preview tab gives way, unless it has unsaved changes.
        const preview = paths.find((p) => {
          const t = list.find((x) => x.path === p);
          return isFile(t) && t?.preview && !dirty(buffersRef.current.get(p));
        });
        if (preview) {
          paths = paths.map((p) => (p === preview ? path : p));
          const elsewhere = l.groups.some((x, i) => i !== l.focus && x.paths.includes(preview));
          list = elsewhere ? [...list, tab] : list.map((t) => (t.path === preview ? tab : t));
        } else {
          list = [...list, tab];
          paths = [...paths, path];
        }
      }
      return { ...l, tabs: list, groups: replace(l.groups, l.focus, { ...g, paths, active: path }) };
    });
    if (options.line) {
      setReveal({ line: options.line, column: options.column ?? 1, length: options.length, at: Date.now() });
    }
  }, []);

  /**
   * A new tab in the focused group, in the session on screen. A tab of another session (an agent resumed there) waits,
   * hidden, for that session.
   */
  const add = useCallback((tab: EditorTab) => {
    const here = sessionRef.current;
    const stamped: EditorTab =
      tab.kind === 'terminal' || tab.kind === 'chat'
        ? { ...tab, workspace: tab.workspace ?? here }
        : { ...tab, session: tab.session ?? here };
    setLayout((l) => {
      const g = l.groups[l.focus];
      if (!g) return l;
      if (!belongs(stamped, here, homeRef.current)) return { ...l, tabs: [...l.tabs, stamped] };
      return {
        ...l,
        tabs: [...l.tabs, stamped],
        groups: replace(l.groups, l.focus, { ...g, paths: [...g.paths, stamped.path], active: stamped.path }),
      };
    });
  }, []);

  /** A terminal in the current folder: the shell, or `command` (docker logs -f, say). */
  const openTerminal = useCallback(
    (
      command: string[] | null = null,
      title = 'Terminal',
      dir: string | null = null,
      agent: string | null = null,
      inWorkspace: string | null = null,
      conversation: string | null = null,
      member: string | null = null,
      account: string | null = null,
      designServer = false,
    ) => {
      const path = `terminal:${crypto.randomUUID()}`;
      const started = agent ? new Date().toISOString() : null;
      add({
        path,
        preview: false,
        kind: 'terminal',
        title,
        command,
        dir,
        agent,
        workspace: inWorkspace,
        conversation,
        started,
        member,
        ...(account ? { account } : {}),
        ...(designServer ? { designServer } : {}),
      });
      return path;
    },
    [add],
  );

  /** A chat with an agent, in the current folder. `chatId` brings back a transcript (an agent cut off by a restart). */
  const openChat = useCallback(
    (
      title: string,
      agent: string,
      inWorkspace: string | null,
      conversation: string | null = null,
      more: Pick<EditorTab, 'resume' | 'prompt' | 'notice'> & { chatId?: string } = {},
    ) => {
      const { chatId, ...rest } = more;
      const path = `chat:${chatId ?? crypto.randomUUID()}`;
      add({
        path,
        preview: false,
        kind: 'chat',
        title,
        agent,
        workspace: inWorkspace,
        conversation,
        started: new Date().toISOString(),
        ...rest,
      });
      return path;
    },
    [add],
  );

  /** The conversation a chat found (its first line says which). */
  const setConversation = useCallback((path: string, conversation: string) => {
    setLayout((l) =>
      l.tabs.some((t) => t.path === path && t.conversation !== conversation)
        ? { ...l, tabs: l.tabs.map((t) => (t.path === path ? { ...t, conversation } : t)) }
        : l,
    );
  }, []);

  /**
   * An agent's tab becomes a chat or a terminal on the same conversation, in the same place. `command` is the
   * terminal's arguments (resuming `conversation`); a chat resumes it by itself.
   */
  const setInterface = useCallback(
    (path: string, kind: 'chat' | 'terminal', conversation: string, command: string[]) => {
      const next = `${kind}:${crypto.randomUUID()}`;
      setLayout((l) => {
        const tab = l.tabs.find((t) => t.path === path);
        if (!tab) return l;
        const changed: EditorTab =
          kind === 'terminal'
            ? { ...tab, path: next, kind, command, conversation, resume: undefined, prompt: null, notice: null }
            : {
                ...tab,
                path: next,
                kind,
                command: null,
                conversation,
                resume: true,
                prompt: null,
                notice: 'Continued from the terminal.',
              };
        return {
          ...l,
          tabs: l.tabs.map((t) => (t.path === path ? changed : t)),
          groups: l.groups.map((g) => ({
            ...g,
            paths: g.paths.map((p) => (p === path ? next : p)),
            active: g.active === path ? next : g.active,
          })),
        };
      });
      return next;
    },
    [],
  );

  const openBrowser = useCallback(
    (url: string, title?: string) => {
      const path = `browser-${crypto.randomUUID().slice(0, 8)}`;
      add({ path, preview: false, kind: 'browser', url, title: title ?? url });
      return path;
    },
    [add],
  );

  /** A new simulator tab: its own device and view. */
  const openSimulator = useCallback(() => {
    add({
      path: `simulator-${crypto.randomUUID().slice(0, 8)}`,
      preview: false,
      kind: 'simulator',
      title: 'Simulator',
    });
  }, [add]);

  /** A file's git changes, staged or not, in a tab of the focused group; shown again if already open. */
  const openChanges = useCallback((file: string, staged: boolean) => {
    const path = `${staged ? 'staged' : 'changes'}:${file}`;
    const name = file.slice(file.lastIndexOf('/') + 1);
    const title = `${name} (${staged ? 'staged' : 'changes'})`;
    setLayout((l) => {
      const at = l.groups.findIndex((g) => g.paths.includes(path));
      const g = l.groups[at];
      if (g) return { ...l, focus: at, groups: replace(l.groups, at, { ...g, active: path }) };
      const focused = l.groups[l.focus];
      if (!focused) return l;
      const tab: EditorTab = { path, preview: false, kind: 'changes', title, file, staged };
      return {
        ...l,
        tabs: [...l.tabs.filter((t) => t.path !== path), tab],
        groups: replace(l.groups, l.focus, { ...focused, paths: [...focused.paths, path], active: path }),
      };
    });
  }, []);

  /** A tab of the focused group that is not a file (a diff, the merge editor); shown again if already open. */
  const openSpecial = useCallback((tab: EditorTab) => {
    const path = tab.path;
    setLayout((l) => {
      const at = l.groups.findIndex((g) => g.paths.includes(path));
      const g = l.groups[at];
      if (g) return { ...l, focus: at, groups: replace(l.groups, at, { ...g, active: path }) };
      const focused = l.groups[l.focus];
      if (!focused) return l;
      return {
        ...l,
        tabs: [...l.tabs.filter((t) => t.path !== path), tab],
        groups: replace(l.groups, l.focus, { ...focused, paths: [...focused.paths, path], active: path }),
      };
    });
  }, []);

  /** A file's changes in one commit (against its first parent), read only. */
  const openCommit = useCallback(
    (file: string, commit: { hash: string; subject?: string; from?: string | null }) => {
      const name = file.slice(file.lastIndexOf('/') + 1);
      openSpecial({
        path: `commit:${commit.hash}:${file}`,
        preview: false,
        kind: 'changes',
        title: `${name} (${commit.hash.slice(0, 7)})`,
        file,
        commit: commit.hash,
        from: commit.from ?? null,
        subject: commit.subject,
      });
    },
    [openSpecial],
  );

  /** A conflicted file in the 3-way merge editor: current, the result, incoming. */
  const openMerge = useCallback(
    (file: string) => {
      const name = file.slice(file.lastIndexOf('/') + 1);
      openSpecial({ path: `merge:${file}`, preview: false, kind: 'merge', title: `${name} (merge)`, file });
    },
    [openSpecial],
  );

  /** Two files against each other, the right one editable. */
  const openCompare = useCallback(
    (left: string, right: string) => {
      const name = (path: string) => path.slice(path.lastIndexOf('/') + 1);
      openSpecial({
        path: `compare:${left}:${right}`,
        preview: false,
        kind: 'compare',
        title: `${name(left)} ↔ ${name(right)}`,
        file: right,
        against: left,
        session: sessionRef.current,
      });
    },
    [openSpecial],
  );

  /**
   * A file outside the project's folder that a chat's agent opened, or (no chat) a source of the program being
   * debugged, read only; shown again if already open.
   */
  const openOutside = useCallback((file: string, chat: string | null) => {
    const path = `outside:${file}`;
    setLayout((l) => {
      const at = l.groups.findIndex((g) => g.paths.includes(path));
      const g = l.groups[at];
      if (g) return { ...l, focus: at, groups: replace(l.groups, at, { ...g, active: path }) };
      const focused = l.groups[l.focus];
      if (!focused) return l;
      const title = file.slice(file.lastIndexOf('/') + 1);
      const tab: EditorTab = { path, preview: false, kind: 'outside', title, file, session: sessionRef.current };
      if (chat) tab.chat = chat;
      return {
        ...l,
        tabs: [...l.tabs.filter((t) => t.path !== path), tab],
        groups: replace(l.groups, l.focus, { ...focused, paths: [...focused.paths, path], active: path }),
      };
    });
  }, []);

  /** Changes Claude Code proposes to a file, in a tab of the focused group (the same tab name replaces it). */
  const openDiff = useCallback((tab: string, file: string, proposed: string) => {
    const path = `diff:${tab}`;
    const diff: EditorTab = { path, preview: false, kind: 'diff', title: tab, file, proposed };
    setLayout((l) => {
      if (l.tabs.some((t) => t.path === path)) {
        const at = Math.max(
          0,
          l.groups.findIndex((g) => g.paths.includes(path)),
        );
        const g = l.groups[at];
        return {
          ...l,
          focus: at,
          tabs: l.tabs.map((t) => (t.path === path ? diff : t)),
          groups: g ? replace(l.groups, at, { ...g, active: path }) : l.groups,
        };
      }
      const g = l.groups[l.focus];
      if (!g) return l;
      return {
        ...l,
        tabs: [...l.tabs, diff],
        groups: replace(l.groups, l.focus, { ...g, paths: [...g.paths, path], active: path }),
      };
    });
  }, []);

  /** The project's Docker dashboard, once. */
  const openDocker = useCallback(() => {
    const path = 'docker:dashboard';
    setLayout((l) => {
      const at = l.groups.findIndex((g) => g.paths.includes(path));
      const has = l.groups[at];
      if (has) return { ...l, focus: at, groups: replace(l.groups, at, { ...has, active: path }) };
      const g = l.groups[l.focus];
      if (!g) return l;
      return {
        ...l,
        tabs: [...l.tabs, { path, preview: false, kind: 'docker', title: 'Docker' }],
        groups: replace(l.groups, l.focus, { ...g, paths: [...g.paths, path], active: path }),
      };
    });
  }, []);

  /** A terminal's or a browser page's title, a page's address. */
  const describe = useCallback((path: string, info: Pick<EditorTab, 'title' | 'url'>) => {
    setLayout((l) => {
      const changed = l.tabs.some(
        (t) => t.path === path && (t.title !== (info.title ?? t.title) || t.url !== (info.url ?? t.url)),
      );
      return changed ? { ...l, tabs: l.tabs.map((t) => (t.path === path ? { ...t, ...info } : t)) } : l;
    });
  }, []);

  const pin = useCallback((path: string) => {
    setLayout((l) => ({ ...l, tabs: l.tabs.map((t) => (t.path === path ? { ...t, preview: false } : t)) }));
  }, []);

  /** Shows a tab: in the focused group if it is there, else in the group that has it, which takes the focus. */
  const setActive = useCallback((path: string | null) => {
    setLayout((l) => {
      if (path === null) return l;
      const at = l.groups[l.focus]?.paths.includes(path) ? l.focus : l.groups.findIndex((g) => g.paths.includes(path));
      const g = l.groups[at];
      if (!g) return l;
      return { ...l, focus: at, groups: replace(l.groups, at, { ...g, active: path }) };
    });
  }, []);

  /** A tab of a given group on screen, and that group focused. */
  const activate = useCallback((at: number, path: string) => {
    setLayout((l) => {
      const g = l.groups[at];
      if (!g?.paths.includes(path)) return l;
      return { ...l, focus: at, groups: replace(l.groups, at, { ...g, active: path }) };
    });
  }, []);

  const focusGroup = useCallback((at: number) => {
    setLayout((l) => (l.focus === at || !l.groups[at] ? l : { ...l, focus: at }));
  }, []);

  /** Closes a tab in a group (the focused one, or the first that has it). */
  const close = useCallback((path: string, at?: number) => {
    setLayout((l) => {
      const g =
        at ?? (l.groups[l.focus]?.paths.includes(path) ? l.focus : l.groups.findIndex((x) => x.paths.includes(path)));
      // A tab of another session (its agent ended there) is in no group: it just goes.
      if (g < 0) return l.tabs.some((t) => t.path === path) ? { ...l, tabs: l.tabs.filter((t) => t.path !== path) } : l;
      return without(l, g, path);
    });
  }, []);

  /**
   * Closes the tabs of group `at` that `which` picks: never a pinned one, a terminal (an agent may run there) or one
   * with unsaved changes.
   */
  const closeWhere = useCallback((at: number, which: (path: string, index: number, paths: string[]) => boolean) => {
    setLayout((l) => {
      const g = l.groups[at];
      if (!g) return l;
      const id = g.id;
      let next = l;
      g.paths.forEach((p, index) => {
        const t = l.tabs.find((x) => x.path === p);
        if (
          !which(p, index, g.paths) ||
          t?.pinned ||
          t?.kind === 'terminal' ||
          t?.kind === 'chat' ||
          dirty(buffersRef.current.get(p))
        )
          return;
        next = without(
          next,
          next.groups.findIndex((x) => x.id === id),
          p,
        );
      });
      return next;
    });
  }, []);

  /** Closes the other tabs of the group the tab is in (the one right-clicked). */
  const closeOthers = useCallback(
    (path: string, at: number) => {
      closeWhere(at, (p) => p !== path);
      activate(at, path);
    },
    [closeWhere, activate],
  );

  /** Pins a tab (first in its groups, kept by the bulk closes), or unpins it. */
  const togglePinned = useCallback((path: string) => {
    setLayout((l) => {
      const tabs = l.tabs.map((t) => (t.path === path ? { ...t, pinned: !t.pinned, preview: false } : t));
      const pinned = (p: string) => tabs.some((t) => t.path === p && t.pinned);
      const groups = l.groups.map((g) =>
        g.paths.includes(path) ? { ...g, paths: [...g.paths.filter(pinned), ...g.paths.filter((p) => !pinned(p))] } : g,
      );
      return { ...l, tabs, groups };
    });
  }, []);

  // The tabs closed, newest last, for ⇧⌘T: files and pages (a new worktree's tabs are not closed ones).
  const closed = useRef<EditorTab[]>([]);
  const before = useRef<{ key: string; tabs: EditorTab[] }>({ key, tabs });
  useEffect(() => {
    const previous = before.current;
    before.current = { key, tabs };
    if (previous.key !== key) return;
    const open = new Set(tabs.map((t) => t.path));
    const gone = previous.tabs.filter((t) => !open.has(t.path) && (isFile(t) || t.kind === 'browser'));
    if (gone.length > 0)
      closed.current = [...closed.current.filter((t) => open.has(t.path) === false), ...gone].slice(-30);
  }, [key, tabs]);

  /**
   * Splits the focused group: the new one, next to it, shows the same file, or a new terminal next to a terminal.
   * `grid` makes four groups.
   */
  const split = useCallback((how: SplitDirection | 'grid') => {
    setLayout((l) => {
      if (how === 'grid') {
        const groups = [...l.groups];
        while (groups.length < MAX_GROUPS) groups.push(group([], null));
        return { ...l, groups };
      }
      if (l.groups.length >= MAX_GROUPS) return l;
      const current = l.groups[l.focus];
      const shown = l.tabs.find((t) => t.path === current?.active);
      let { tabs: list } = l;
      let fresh = group([], null);
      if (shown && isFile(shown)) {
        fresh = group([shown.path], shown.path);
        list = list.map((t) => (t.path === shown.path ? { ...t, preview: false } : t));
      } else if (shown?.kind === 'terminal') {
        const path = `terminal:${crypto.randomUUID()}`;
        list = [...list, { path, preview: false, kind: 'terminal', title: 'Terminal', dir: shown.dir ?? null }];
        fresh = group([path], path);
      }
      const groups = [...l.groups];
      groups.splice(l.focus + 1, 0, fresh);
      return { ...l, tabs: list, groups, focus: l.focus + 1, direction: l.groups.length === 1 ? how : l.direction };
    });
  }, []);

  /** Closes a group and its tabs (a file another group shows stays there). */
  const closeGroup = useCallback((at: number) => {
    setLayout((l) => {
      const g = l.groups[at];
      if (!g || l.groups.length === 1) return l;
      const groups = l.groups.filter((_, i) => i !== at);
      const shown = new Set(groups.flatMap((x) => x.paths));
      const focus = Math.min(l.focus > at ? l.focus - 1 : l.focus, groups.length - 1);
      return { ...l, groups, focus, tabs: l.tabs.filter((t) => shown.has(t.path)) };
    });
  }, []);

  /** Moves a tab to another group (dragged there), which shows it and takes the focus. */
  /** Moves a tab to another group, or to another place in its own: before the tab `before`, or last. */
  const move = useCallback((path: string, from: number, to: number, before: string | null = null) => {
    setLayout((l) => {
      const target = l.groups[to];
      if (!target || !l.groups[from]?.paths.includes(path) || before === path) return l;
      if (from === to && before === null) return l;
      const rest = target.paths.filter((p) => p !== path);
      const index = before === null ? rest.length : rest.indexOf(before);
      const paths = [
        ...rest.slice(0, index < 0 ? rest.length : index),
        path,
        ...rest.slice(index < 0 ? rest.length : index),
      ];
      const added = { ...l, groups: replace(l.groups, to, { ...target, paths, active: path }) };
      if (from === to) return { ...added, focus: to };
      const next = without(added, from, path);
      return {
        ...next,
        focus: Math.max(
          0,
          next.groups.findIndex((g) => g.id === target.id),
        ),
      };
    });
  }, []);

  /**
   * Moves a tab out of its group into a new one beside group `at` (after it, or `first` before it): dragged to that
   * group's edge. A file that is its group's only tab stays there too, as the same file split in two.
   */
  const splitWith = useCallback((path: string, from: number, at: number, how: SplitDirection, first = false) => {
    setLayout((l) => {
      const source = l.groups[from];
      if (l.groups.length >= MAX_GROUPS || !source?.paths.includes(path)) return l;
      const copy = from === at && source.paths.length === 1;
      if (copy && !isFilePath(path)) return l;
      const fresh = group([path], path);
      const groups = [...l.groups];
      const place = first ? at : at + 1;
      groups.splice(place, 0, fresh);
      const direction = l.groups.length === 1 ? how : l.direction;
      const shifted = from >= place ? from + 1 : from;
      const next = copy ? { ...l, groups, direction } : without({ ...l, groups, direction }, shifted, path);
      return {
        ...next,
        focus: Math.max(
          0,
          next.groups.findIndex((g) => g.id === fresh.id),
        ),
      };
    });
  }, []);

  const edit = useCallback(
    (path: string, text: string) => {
      const buffer = buffersRef.current.get(path);
      if (buffer?.text === text && !buffer.typing) return;
      update(path, { text, typing: false });
      keep(path, buffer && text === buffer.saved ? null : text);
      // Typing in a preview keeps it, as VS Code does.
      if (buffer && text !== buffer.saved) pin(path);
    },
    [update, pin, keep],
  );

  // A large file's text is made at a pause in typing, not at each key: until then, here is how to read it.
  const late = useRef(new Map<string, { read: () => string; timer: number }>());
  /** Takes the text of a large file as it is in the editor, if it is behind. */
  const settle = useCallback(
    (path: string) => {
      const waiting = late.current.get(path);
      if (!waiting) return;
      window.clearTimeout(waiting.timer);
      late.current.delete(path);
      edit(path, waiting.read());
    },
    [edit],
  );
  /** An edit of a large file: marked unsaved at once, its text taken after a second without another. */
  const editLater = useCallback(
    (path: string, read: () => string) => {
      const waiting = late.current.get(path);
      window.clearTimeout(waiting?.timer);
      late.current.set(path, { read, timer: window.setTimeout(() => settle(path), 1000) });
      if (waiting) return;
      update(path, { typing: true });
      pin(path);
    },
    [settle, update, pin],
  );
  /** The text in the editor now, for what cannot wait for the pause: saving, formatting. */
  const textOf = useCallback(
    (path: string): string | null => late.current.get(path)?.read() ?? buffersRef.current.get(path)?.text ?? null,
    [],
  );

  const save = useCallback(
    async (path: string, overwrite = false, prepared?: string): Promise<boolean> => {
      const buffer = buffersRef.current.get(path);
      const waiting = late.current.get(path);
      const typed = waiting ? waiting.read() : (buffer?.text ?? null);
      const text = prepared ?? typed;
      if (!buffer || text === null) return true;
      if (waiting) {
        window.clearTimeout(waiting.timer);
        late.current.delete(path);
      }
      if (text === buffer.saved && !buffer.reformatted) {
        if (waiting) update(path, { text, typing: false });
        return true;
      }
      // Changed on disk meanwhile: never overwritten without being asked.
      if (buffer.conflict && !overwrite) {
        setError(`${path} changed on disk: save it with ${keyLabel('⌘S')} to choose which version to keep.`);
        return false;
      }
      try {
        const stamp = await api.writeFile(projectId, path, text, buffer.encoding ?? undefined, buffer.eol ?? undefined);
        const state = { saved: text, reformatted: false, conflict: false, deleted: false, stamp };
        const now = buffersRef.current.get(path)?.text ?? null;
        // Typed while it was being written: the editor is ahead of the disk again.
        const ahead = late.current.has(path) || ![buffer.text, typed, text].includes(now);
        if (ahead) update(path, state);
        else {
          update(path, { ...state, text, typing: false });
          keep(path, null);
        }
        setError(null);
        return true;
      } catch (e) {
        // Not saved: its text stays unsaved, as typed.
        if (waiting && !late.current.has(path) && typed !== null) edit(path, typed);
        setError(errorMessage(e));
        return false;
      }
    },
    [projectId, update, keep, edit],
  );

  /** The files with unsaved changes. */
  const unsaved = useCallback(
    () => [...buffersRef.current].filter(([path, buffer]) => isFilePath(path) && dirty(buffer)).map(([path]) => path),
    [],
  );

  /** Saves every file with unsaved changes; whether they all saved. `settled`: not a large file still being typed in. */
  const saveAll = useCallback(
    async (settled = false) => {
      const paths = unsaved().filter((path) => !settled || !late.current.has(path));
      const results = await Promise.all(paths.map((path) => save(path)));
      return results.every(Boolean);
    },
    [unsaved, save],
  );

  /** Drops a file's unsaved changes: it shows what the disk holds. */
  const discard = useCallback(
    (path: string) => {
      const drop = () => {
        const buffer = buffersRef.current.get(path);
        if (buffer) update(path, { text: buffer.saved, reformatted: false, conflict: false });
        keep(path, null);
      };
      // The editor is ahead of `text`: it must first change for its going back to be one.
      if (late.current.has(path)) {
        settle(path);
        window.setTimeout(drop);
      } else drop();
    },
    [update, keep, settle],
  );

  /** The next or previous tab of the focused group. */
  const cycle = useCallback((step: number) => {
    setLayout((l) => {
      const g = l.groups[l.focus];
      if (!g || g.paths.length === 0) return l;
      const at = g.paths.findIndex((p) => p === g.active);
      const next = g.paths[(at + step + g.paths.length) % g.paths.length] ?? null;
      return { ...l, groups: replace(l.groups, l.focus, { ...g, active: next }) };
    });
  }, []);

  return {
    tabs,
    active,
    groups,
    focus,
    direction,
    buffers,
    reveal,
    error,
    dismissError: () => setError(null),
    setActive,
    activate,
    focusGroup,
    open,
    openTerminal,
    openChat,
    setConversation,
    setInterface,
    openBrowser,
    openSimulator,
    openDocker,
    openDiff,
    openChanges,
    openCommit,
    openMerge,
    openCompare,
    openOutside,
    describe,
    pin,
    close,
    closeOthers,
    split,
    closeGroup,
    move,
    splitWith,
    edit,
    editLater,
    settle,
    textOf,
    save,
    saveAll,
    unsaved,
    discard,
    /** Files changed on disk: the open ones are read again (unsaved changes stay, marked if the disk moved). */
    diskChanged: (paths: string[]) => {
      const changed = new Set(paths);
      for (const path of loaded.current) if (changed.has(path)) void read(path);
    },
    /** Reads the file again from the disk, dropping its unsaved changes. */
    revert: (path: string) => {
      discard(path);
      void read(path);
    },
    /** Saves the file with another encoding or other line endings, at the next save. */
    reformat: (path: string, change: { encoding?: Encoding; eol?: Eol }) =>
      update(path, { ...change, reformatted: true }),
    cycle,
    closeWhere,
    togglePinned,
    /** Opens the tab closed last again (⇧⌘T); false when there is none. */
    reopen: () => {
      const shown = new Set(layout.tabs.map((t) => t.path));
      let tab = closed.current.pop();
      while (tab && shown.has(tab.path)) tab = closed.current.pop();
      if (!tab) return false;
      if (tab.kind === 'browser') openBrowser(tab.url ?? 'about:blank', tab.title);
      else open(tab.path, { pin: true });
      return true;
    },
  };
}

function group(paths: string[], active: string | null): EditorGroup {
  return { id: crypto.randomUUID().slice(0, 8), paths, active };
}

function replace(groups: EditorGroup[], at: number, next: EditorGroup): EditorGroup[] {
  return groups.map((g, i) => (i === at ? next : g));
}

/**
 * A tab out of a group: the next one shows. An emptied group goes, unless it is the last; a tab no group shows any
 * more is closed.
 */
function without(l: Layout, at: number, path: string): Layout {
  const g = l.groups[at];
  if (!g?.paths.includes(path)) return l;
  const index = g.paths.indexOf(path);
  const paths = g.paths.filter((p) => p !== path);
  const active = g.active === path ? (paths[Math.min(index, paths.length - 1)] ?? null) : g.active;
  let groups = replace(l.groups, at, { ...g, paths, active });
  let { focus } = l;
  if (paths.length === 0 && groups.length > 1) {
    groups = groups.filter((_, i) => i !== at);
    focus = Math.min(focus > at ? focus - 1 : focus, groups.length - 1);
  }
  const tabs = groups.some((x) => x.paths.includes(path)) ? l.tabs : l.tabs.filter((t) => t.path !== path);
  return { ...l, tabs, groups, focus };
}

/**
 * Unsaved text kept in localStorage, per worktree: path → text. A million characters in all: WebKit stops at 5 MB (two
 * bytes each) for the whole app, and the layout must still fit. What does not is only in the editor.
 */
const UNSAVED_PREFIX = 'ava.unsaved.';
const MAX_KEPT = 1_000_000;

function unsavedOf(key: string): Record<string, string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(UNSAVED_PREFIX + key) ?? '{}');
    if (typeof value !== 'object' || value === null) return {};
    return Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return {};
  }
}

function rememberUnsaved(key: string, path: string, text: string | null) {
  const kept = unsavedOf(key);
  delete kept[path];
  const others = Object.values(kept).reduce((sum, t) => sum + t.length, 0);
  if (text !== null && others + text.length <= MAX_KEPT) kept[path] = text;
  try {
    if (Object.keys(kept).length === 0) localStorage.removeItem(UNSAVED_PREFIX + key);
    else localStorage.setItem(UNSAVED_PREFIX + key, JSON.stringify(kept));
  } catch {
    // localStorage is full: the text stays in the editor, only not across a restart. An older version of it must not
    // come back in its place.
    if (text !== null) rememberUnsaved(key, path, null);
  }
}

export function dirty(buffer: Buffer | undefined): boolean {
  return Boolean(
    buffer &&
    buffer.text !== null &&
    buffer.saved !== null &&
    (buffer.typing || buffer.text !== buffer.saved || buffer.reformatted),
  );
}

function empty(): Buffer {
  return {
    text: null,
    saved: null,
    loading: false,
    error: null,
    binary: false,
    tooLarge: false,
    encoding: null,
    eol: null,
    reformatted: false,
    conflict: false,
    deleted: false,
    typing: false,
    stamp: null,
  };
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
              session: 'session' in t && typeof t.session === 'string' ? t.session : null,
            },
          ]
        : [],
    );
  } catch {
    return [];
  }
}

type Stored = {
  tabs: EditorTab[];
  active: string | null;
  groups?: { paths: string[]; active: string | null }[];
  direction?: SplitDirection;
};

/**
 * Whether a tab shows in a session (null: the project's folder, `home`). Files always do: each session has its own
 * list. A terminal goes with the folder it runs in, anything else with the session it was opened in.
 */
function belongs(tab: EditorTab, session: string | null, home: string | null): boolean {
  if (isFile(tab)) return true;
  const own = tab.kind === 'terminal' || tab.kind === 'chat' ? (tab.workspace ?? null) : (tab.session ?? null);
  return (own === home ? null : own) === session;
}

/**
 * A session's groups: as it was left in this run of AVA, else as remembered; tabs since closed go, and its tabs no
 * group holds (an agent started for it meanwhile) join the first.
 */
function shownFor(
  tabs: EditorTab[],
  back: Pick<Layout, 'groups' | 'focus' | 'direction'> | undefined,
  saved: Stored,
): Pick<Layout, 'groups' | 'focus' | 'direction'> {
  if (!back) return { ...arranged(tabs, saved), focus: 0 };
  const open = new Set(tabs.map((t) => t.path));
  // Each group keeps its tabs still open, files included: a split stays a split. Files opened since go to the first.
  let groups = back.groups
    .map((g) => {
      const paths = g.paths.filter((p) => open.has(p));
      return { ...g, paths, active: g.active && paths.includes(g.active) ? g.active : (paths[0] ?? null) };
    })
    .filter((g, i) => i === 0 || g.paths.length > 0);
  if (groups.length === 0) groups = [group([], null)];
  const placed = new Set(groups.flatMap((g) => g.paths));
  const first = groups[0];
  if (first) {
    const missing = tabs.map((t) => t.path).filter((p) => !placed.has(p));
    first.paths = [...first.paths, ...missing];
    if (saved.active && first.paths.includes(saved.active)) first.active = saved.active;
    first.active ??= first.paths[0] ?? null;
  }
  return { groups, focus: Math.min(back.focus, groups.length - 1), direction: back.direction };
}

/** The groups as last left: each keeps the tabs still open; a tab in none goes to the first. */
function arranged(tabs: EditorTab[], saved: Stored): { groups: EditorGroup[]; direction: SplitDirection } {
  const open = new Set(tabs.map((t) => t.path));
  const shapes = (saved.groups ?? []).slice(0, MAX_GROUPS);
  const groups = shapes.map((g) => {
    const paths = g.paths.filter((p) => open.has(p));
    return group(paths, g.active && paths.includes(g.active) ? g.active : (paths[0] ?? null));
  });
  if (groups.length === 0) groups.push(group([], saved.active));
  const placed = new Set(groups.flatMap((g) => g.paths));
  const first = groups[0];
  if (first) {
    first.paths = [...first.paths, ...tabs.map((t) => t.path).filter((p) => !placed.has(p))];
    first.active ??= saved.active && open.has(saved.active) ? saved.active : (first.paths[0] ?? null);
  }
  return { groups, direction: saved.direction === 'rows' ? 'rows' : 'columns' };
}

function stored(key: string): Stored {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof value !== 'object' || value === null) return { tabs: [], active: null };
    const tabs = 'tabs' in value && Array.isArray(value.tabs) ? value.tabs : [];
    const active = 'active' in value && typeof value.active === 'string' ? value.active : null;
    return {
      tabs: tabs.flatMap((t: unknown) =>
        typeof t === 'object' && t !== null && 'path' in t && typeof t.path === 'string' && isFilePath(t.path)
          ? [{ path: t.path, preview: false, pinned: 'pinned' in t && t.pinned === true }]
          : [],
      ),
      active,
      groups:
        'groups' in value && Array.isArray(value.groups)
          ? value.groups.flatMap((g: unknown) =>
              typeof g === 'object' && g !== null && 'paths' in g && Array.isArray(g.paths)
                ? [
                    {
                      paths: g.paths.filter((p: unknown): p is string => typeof p === 'string'),
                      active: 'active' in g && typeof g.active === 'string' ? g.active : null,
                    },
                  ]
                : [],
            )
          : undefined,
      direction: 'direction' in value && value.direction === 'rows' ? 'rows' : 'columns',
    };
  } catch {
    return { tabs: [], active: null };
  }
}

/** A session's folder moved: its saved tabs (files, unsaved text) follow it under the new path. */
export function moveTabs(projectId: string, from: string, to: string) {
  for (const prefix of [`ava.editor.${projectId}:`, UNSAVED_PREFIX + `ava.editor.${projectId}:`]) {
    const old = prefix + from;
    const text = localStorage.getItem(old);
    if (text === null) continue;
    localStorage.setItem(prefix + to, text.split(from).join(to));
    localStorage.removeItem(old);
  }
}
