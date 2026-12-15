import {
  ArrowClockwiseIcon,
  ArrowSquareOutIcon,
  ArrowsInLineVerticalIcon,
  BrowserIcon,
  BugIcon,
  CaretRightIcon,
  ClipboardIcon,
  CopyIcon,
  CopySimpleIcon,
  FileCodeIcon,
  FileIcon as PlainFileIcon,
  FileImageIcon,
  FileLockIcon,
  FilePlusIcon,
  FileTextIcon,
  FilesIcon,
  FlaskIcon,
  FolderIcon as PlainFolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GitBranchIcon,
  GitDiffIcon,
  GlobeIcon,
  LinkIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlayIcon,
  ScissorsIcon,
  TerminalWindowIcon,
  TrashIcon,
  WarningIcon,
  XIcon,
} from '@getnothing/icons';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { FileCog, FileTerminal } from 'lucide-react';
import {
  type DragEvent,
  Fragment,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { type FileEntry, type GitStatus, type Project, api, errorMessage, logUiError } from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import { DockerIcon } from '@/lib/brandIcons';
import { shortcutLabel } from '@/lib/commands';
import { useIconUrl } from '@/lib/fileIcons';
import { excluder, outermost, sorted } from '@/lib/fileTree';
import { watchFolder } from '@/lib/folderWatch';
import { baseName } from '@/lib/format';
import type { IconComponent } from '@/lib/icons';
import { serveFile } from '@/lib/native';
import { notify } from '@/lib/notify';
import { optimistic } from '@/lib/optimistic';
import { FILE_MANAGER, isMac } from '@/lib/platform';
import { FILE_DRAG, type OpenOptions } from '@/lib/useEditor';
import type { ProjectActions } from '@/lib/useProjects';

import { compareMenu } from './compareMenu';
import { DebugPanel } from './DebugPanel';
import { DockerPanel } from './DockerPanel';
import { type CommitTarget, SideSection, Timeline, useSectionOpen } from './GitHistory';
import { Outline } from './Outline';
import { type MenuItem, useOverlay } from './Overlay';
import { ProblemsPanel } from './ProblemsPanel';
import { RunPanel } from './RunPanel';
import { SearchPanel } from './SearchPanel';
import { SourceControl } from './SourceControl';
import { Tabs } from './Tabs';
import { TestPanel } from './TestPanel';
import { Button, IconButton } from './ui';

type Listing = FileEntry[] | 'loading' | { error: string };

type Row = { entry: FileEntry; depth: number };

/** A change the explorer can take back: files moved (or renamed), or new ones. */
type Undo =
  | {
      kind: 'move';
      moves: [string, string][];
      /** Whether the imports followed, so undoing puts them back too. */
      imports?: boolean;
    }
  | { kind: 'create'; paths: string[] };

/** Rows dragged inside the explorer: their paths, as JSON. */
const ENTRIES_DRAG = 'application/x-ava-entries';

/** A name being typed in the tree: a rename, or a new file or folder in `dir`. */
type Editing = { kind: 'rename'; path: string } | { kind: 'new'; dir: string; folder: boolean };

/** What ⌘C or ⌘X took, for ⌘V: shared by every project's explorer. */
let clipboard: { projectId: string; paths: string[]; cut: boolean } | null = null;

const parentOf = (path: string) => path.split('/').slice(0, -1).join('/');

type Listings = Map<string, Listing>;

/** The listings without these paths (and what is inside them): what a move or the Trash will leave. */
function without(listings: Listings, paths: string[]): Listings {
  const gone = (path: string) => paths.some((p) => path === p || path.startsWith(`${p}/`));
  return new Map([...listings].map(([dir, l]) => [dir, Array.isArray(l) ? l.filter((e) => !gone(e.path)) : l]));
}

/** The listings with this entry in its folder, if that folder is listed. */
function withEntry(listings: Listings, entry: FileEntry): Listings {
  const dir = parentOf(entry.path);
  const listing = listings.get(dir);
  if (!Array.isArray(listing) || listing.some((e) => e.path === entry.path)) return listings;
  return new Map(listings).set(dir, [...listing, entry]);
}

const entryAt = (listings: Listings, path: string): FileEntry | undefined => {
  const listing = listings.get(parentOf(path));
  return Array.isArray(listing) ? listing.find((e) => e.path === path) : undefined;
};

/** The folder an action on an entry works in: the folder itself, a file's own folder, or the root. */
function folderOf(target: FileEntry | null): string {
  if (!target) return '';
  return target.dir ? target.path : parentOf(target.path);
}

const MIN_WIDTH = 200;
const MAX_WIDTH = 520;

/**
 * The project's folder, like Orca's explorer: folders open one level at a time, names take the colour of their git
 * status (a folder the colour of what changed inside it) and ignored files fade. A double click opens a file in the
 * editor found on this Mac; the context menu has the rest. Reloads when AVA comes back to the front.
 */
export type ExplorerView = 'files' | 'changes' | 'search' | 'run' | 'tests' | 'debug' | 'problems' | 'docker';

/** Asks the explorer to show a view, and to put the focus in it (the filter or the search field). */
/** `reveal`: a file to show in the tree, its folders opened; `branches`: the branch picker, in Changes. */
/** `timeline`: the open file's Timeline, unfolded; `graph`: Source control's commit graph, unfolded. */
export type ExplorerRequest = {
  view: ExplorerView;
  focus: boolean;
  at: number;
  reveal?: string;
  branches?: boolean;
  timeline?: boolean;
  graph?: boolean;
};

export function FileExplorer({
  project,
  actions,
  request,
  onOpenFile,
  onTerminal,
  onBrowser,
  onDocker,
  onOpenChanges,
  onOpenCommit,
  onOpenMerge,
  onCompare,
  activeFile = null,
  openFiles = [],
  side = 'right',
}: {
  /** Which side of the window it stands on: `explorer.side` in settings.json, the right by default. */
  side?: 'left' | 'right';
  /** The files open in the editor (search: open editors only, and files kept from replace while unsaved). */
  openFiles?: { path: string; dirty: boolean }[];
  project: Project;
  /** The file shown in the editor: revealed in the tree (`explorer.autoReveal`). */
  activeFile?: string | null;
  actions: ProjectActions;
  request: ExplorerRequest | null;
  onOpenFile: (path: string, options?: OpenOptions) => void;
  /** A terminal tab: a command (or the shell) in a folder of the project. */
  onTerminal: (command: string[] | null, title: string, dir?: string | null) => void;
  onBrowser: (url: string, title?: string) => void;
  /** Opens the project's Docker dashboard in an editor tab. */
  onDocker: () => void;
  /** A file's git changes in a diff tab: the staged ones, or the others. */
  onOpenChanges: (path: string, staged: boolean) => void;
  /** A file's change in one commit (the Timeline, the graph). */
  onOpenCommit: (path: string, commit: CommitTarget) => void;
  /** A conflicted file in the merge editor. */
  onOpenMerge: (path: string) => void;
  /** Two files against each other, in a tab. */
  onCompare: (left: string, right: string) => void;
}) {
  const [timelineOpen, toggleTimeline, setTimelineOpen] = useSectionOpen('ava.explorer.timeline', false);
  const [outlineOpen, toggleOutline] = useSectionOpen('ava.explorer.outline', false);
  const [listings, setListings] = useState<Map<string, Listing>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(() => stored(`ava.explorer.open.${project.id}`));
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // Several rows, picked with ⌘-click and ⇧-click; `selected` is the one the keys move from.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const select = useCallback((path: string) => {
    setSelected(path);
    setPicked(new Set([path]));
    anchor.current = path;
  }, []);
  /** What an action on a row applies to: the picked rows when it is one of them, else that row. */
  const targetsOf = (path: string) => (picked.has(path) && picked.size > 1 ? outermost([...picked]) : [path]);
  /** The rows picked with this one, when they are all files: what "Compare the two files" takes. */
  const pickedFiles = (path: string) => {
    const files = picked.has(path) && picked.size > 1 ? [...picked] : [path];
    return files.every((p) => p === path || entryAt(listings, p)?.dir === false) ? files : [path];
  };
  // ⌘Z: the explorer's last change, undone.
  const undo = useRef<Undo[]>([]);
  const settingsExclude = useSettingValue('files.exclude');
  const sortOrder = useSettingValue('explorer.sortOrder');
  const autoReveal = useSettingValue('explorer.autoReveal') !== false;
  const importsOnMove = useSettingValue('js/ts.updateImportsOnFileMove.enabled');
  const [dropDir, setDropDir] = useState<string | null>(null);
  const openTimer = useRef(-1);
  const [filter, setFilter] = useState<string | null>(null);
  const [editor, setEditor] = useState<string | null>(null);
  const [width, setWidth] = useState(() => Number(localStorage.getItem('ava.explorer.width')) || 300);
  const [view, setView] = useState<ExplorerView>(() => {
    const saved = localStorage.getItem('ava.explorer.view');
    return saved === 'changes' ||
      saved === 'search' ||
      saved === 'run' ||
      saved === 'tests' ||
      saved === 'debug' ||
      saved === 'problems' ||
      saved === 'docker'
      ? saved
      : 'files';
  });
  const [focusSearch, setFocusSearch] = useState(0);
  function show(next: ExplorerView) {
    setView(next);
    localStorage.setItem('ava.explorer.view', next);
  }

  useEffect(() => {
    if (!request) return;
    show(request.view);
    if (request.timeline) setTimelineOpen(true);
    if (request.focus && request.view === 'files') setFilter((f) => f ?? '');
    if (request.view === 'search') setFocusSearch(request.at);
    if (!request.focus && request.view === 'files') tree.current?.focus();
    const target = request.reveal;
    if (target) {
      const folders = target
        .split('/')
        .slice(0, -1)
        .map((_, i, parts) => parts.slice(0, i + 1).join('/'));
      setExpanded((set) => new Set([...set, ...folders]));
      for (const folder of folders) void load(folder);
      select(target);
      setTimeout(() => {
        tree.current?.querySelector(`[data-path="${CSS.escape(target)}"]`)?.scrollIntoView({ block: 'center' });
      }, 300);
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once per request
  }, [request]);
  const tree = useRef<HTMLDivElement>(null);
  // explorer.autoReveal: the file shown in the editor, its folders opened and its row in view.
  useEffect(() => {
    if (!autoReveal || !activeFile || view !== 'files') return;
    const folders = activeFile
      .split('/')
      .slice(0, -1)
      .map((_, i, parts) => parts.slice(0, i + 1).join('/'));
    setExpanded((set) => (folders.every((f) => set.has(f)) ? set : new Set([...set, ...folders])));
    for (const folder of folders) if (!listings.has(folder)) void load(folder);
    if (!picked.has(activeFile) || picked.size !== 1) select(activeFile);
    const timer = setTimeout(() => {
      tree.current?.querySelector(`[data-path="${CSS.escape(activeFile)}"]`)?.scrollIntoView({ block: 'nearest' });
    }, 200);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- when the shown file changes
  }, [activeFile, autoReveal, view]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const { openMenu, openMenuAt, confirm } = useOverlay();
  // The session chosen on the left, or the project's folder.
  const root = project.workspace ?? project.path;

  const load = useCallback(
    async (path: string) => {
      setListings((m) => (m.has(path) ? m : new Map(m).set(path, 'loading')));
      try {
        const entries = await api.listDir(project.id, path);
        setListings((m) => new Map(m).set(path, entries));
      } catch (e) {
        setListings((m) => new Map(m).set(path, { error: errorMessage(e) }));
      }
    },
    [project.id],
  );

  const refresh = useCallback(() => {
    if (!root) return;
    for (const path of ['', ...expanded]) void load(path);
    api
      .gitStatus(project.id)
      .then(setStatus)
      .catch((e: unknown) => {
        logUiError(`Couldn’t read the git status: ${errorMessage(e)}`);
        setStatus(null);
      });
  }, [root, expanded, load, project.id]);

  // The first listing, and again when the folder changes.
  useEffect(() => {
    setListings(new Map());
    refresh();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- only on a new folder; `refresh` changes as folders open
  }, [root]);

  useEffect(() => {
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);
  // Files written outside AVA's editor (agents): the tree and git status follow.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => (root ? watchFolder(project.id, () => refreshRef.current()) : undefined), [project.id, root]);

  useEffect(() => {
    void api.preferredEditor().then(setEditor);
  }, []);

  useEffect(() => {
    localStorage.setItem(`ava.explorer.open.${project.id}`, JSON.stringify([...expanded]));
  }, [expanded, project.id]);

  function toggle(path: string, open?: boolean) {
    setExpanded((set) => {
      const next = new Set(set);
      const opening = open ?? !set.has(path);
      if (opening) {
        next.add(path);
        if (!listings.has(path)) void load(path);
      } else {
        for (const p of set) if (p === path || p.startsWith(`${path}/`)) next.delete(p);
      }
      return next;
    });
  }

  const query = filter?.trim().toLowerCase() ?? '';
  const excluded = useMemo(() => excluder(settingsExclude), [settingsExclude]);
  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (path: string, depth: number) => {
      const listing = listings.get(path);
      if (!Array.isArray(listing)) return;
      for (const entry of sorted(listing, sortOrder)) {
        if (excluded(entry.path)) continue;
        out.push({ entry, depth });
        if (entry.dir && expanded.has(entry.path)) walk(entry.path, depth + 1);
      }
    };
    walk('', 0);
    if (!query) return out;
    // A match keeps the folders above it.
    const keep = new Set<string>();
    for (const { entry } of out) {
      if (!entry.name.toLowerCase().includes(query)) continue;
      const parts = entry.path.split('/');
      for (let i = 1; i <= parts.length; i++) keep.add(parts.slice(0, i).join('/'));
    }
    return out.filter((r) => keep.has(r.entry.path));
  }, [listings, expanded, query, excluded, sortOrder]);

  const decorations = useMemo(() => decorate(status), [status]);
  const changeCount = Object.keys(status?.files ?? {}).length;

  function open(entry: FileEntry) {
    if (entry.dir) toggle(entry.path);
    else onOpenFile(entry.path, { pin: true });
  }

  /** Opens something outside AVA (an editor, Terminal); a failure says why in a toast. */
  async function run(task: () => Promise<void>) {
    await optimistic({ call: task, error: 'Couldn’t open it' });
  }

  /**
   * Runs a change to the files, then lists again what it touched. `guess` shows it in the tree at once; a failure says
   * why in a toast, with Retry, and the folders, listed again, put the tree back.
   */
  async function change(
    error: string,
    task: () => Promise<unknown>,
    {
      pick,
      record,
      guess,
    }: {
      pick?: (result: unknown) => string | undefined;
      record?: (result: unknown) => Undo | null;
      guess?: (listings: Listings) => Listings;
    } = {},
  ) {
    let result: unknown;
    const saved = await optimistic({
      apply: () => guess && setListings(guess),
      call: async () => (result = await task()),
      rollback: refresh,
      error,
    });
    if (!saved) return;
    refresh();
    const done = record?.(result);
    if (done) undo.current = [...undo.current.slice(-49), done];
    if (done?.kind === 'move')
      void followImports(done.moves, false).then((followed) => {
        done.imports = followed;
      });
    const path = pick?.(result);
    if (path) select(path);
  }

  /**
   * After a move or a rename, the imports that pointed to the files (and theirs) follow, as VS Code's
   * `js/ts.updateImportsOnFileMove.enabled`: `prompt` (the default) asks first, `always` does not, `never` leaves them.
   * Undoing a move puts them back without asking.
   */
  async function followImports(moves: [string, string][], undoing: boolean): Promise<boolean> {
    if (importsOnMove === 'never' || moves.length === 0) return false;
    try {
      if (importsOnMove !== 'always' && !undoing) {
        const found = await api.updateImports(project.id, moves, false);
        if (found.length === 0) return false;
        const imports = found.reduce((n, f) => n + f.count, 0);
        const files = found.length === 1 ? baseName(found[0]?.path ?? '') : `${found.length} files`;
        const ok = await confirm({
          title: `Update ${imports === 1 ? 'the import' : `${imports} imports`} in ${files}?`,
          body: 'They point to what you moved. Set js/ts.updateImportsOnFileMove.enabled to "always" or "never" in settings.json to stop asking.',
          confirmLabel: 'Update imports',
        });
        if (!ok) return false;
      }
      const changed = await api.updateImports(project.id, moves, true);
      if (changed.length) refresh();
      return true;
    } catch (e) {
      notify.error('Couldn’t update the imports', e);
      return false;
    }
  }

  /** Where a new file goes: inside a folder, beside a file. */
  function startNew(target: FileEntry | null, folder: boolean) {
    const dir = folderOf(target);
    if (dir) toggle(dir, true);
    setEditing({ kind: 'new', dir, folder });
  }

  function copyTo(paths: string[], cut: boolean) {
    clipboard = { projectId: project.id, paths, cut };
  }

  function paste(target: FileEntry | null) {
    const taken = clipboard;
    if (!taken || taken.projectId !== project.id) return;
    if (taken.cut) clipboard = null;
    place(taken.paths, folderOf(target), !taken.cut);
  }

  /** Moves (or copies) paths into a folder: a paste, or a drop. */
  function place(paths: string[], dir: string, copy: boolean) {
    const moving = copy ? paths : paths.filter((p) => parentOf(p) !== dir && dir !== p && !dir.startsWith(`${p}/`));
    if (!moving.length) return;
    if (dir) toggle(dir, true);
    void change(copy ? 'Couldn’t paste' : 'Couldn’t move', () => api.pasteEntries(project.id, moving, dir, !copy), {
      pick: (r) => (Array.isArray(r) && typeof r[0] === 'string' ? r[0] : undefined),
      record: (r) => {
        if (!Array.isArray(r)) return null;
        const to = r.filter((x): x is string => typeof x === 'string');
        if (copy) return { kind: 'create', paths: to };
        return {
          kind: 'move',
          moves: moving.flatMap((from, i): [string, string][] => (to[i] && to[i] !== from ? [[from, to[i]]] : [])),
        };
      },
      // A move shows at once: the rows leave their folder for the new one. A copy waits for its new names.
      guess: copy
        ? undefined
        : (listings) =>
            moving.reduce(
              (next, from) => {
                const entry = entryAt(listings, from);
                const path = dir ? `${dir}/${baseName(from)}` : baseName(from);
                return entry ? withEntry(next, { ...entry, path }) : next;
              },
              without(listings, moving),
            ),
    });
  }

  async function remove(paths: string[]) {
    const one = paths.length === 1 ? baseName(paths[0] ?? '') : null;
    const ok = await confirm({
      title: one ? `Move ${one} to the Trash?` : `Move ${paths.length} items to the Trash?`,
      body: `You can put them back from the Trash in ${FILE_MANAGER}.`,
      confirmLabel: 'Move to Trash',
      danger: true,
    });
    if (ok) {
      void change('Couldn’t move to the Trash', () => api.trashEntries(project.id, paths), {
        guess: (listings) => without(listings, paths),
      });
    }
  }

  /** ⌘Z: moves and renames go back; new files and copies go to the Trash (after asking). */
  async function undoLast() {
    const last = undo.current.at(-1);
    if (!last) return;
    if (last.kind === 'create') {
      const ok = await confirm({
        title:
          last.paths.length === 1
            ? `Undo: move ${baseName(last.paths[0] ?? '')} to the Trash?`
            : `Undo: move ${last.paths.length} new items to the Trash?`,
        body: 'They were created or copied here; you can put them back from the Trash.',
        confirmLabel: 'Move to Trash',
        danger: true,
      });
      if (!ok) return;
    }
    undo.current = undo.current.slice(0, -1);
    if (last.kind === 'move') {
      const back = last.moves.map(([from, to]): [string, string] => [to, from]).reverse();
      void change('Couldn’t undo the move', () => api.moveEntries(project.id, back), {
        pick: () => last.moves[0]?.[0],
      }).then(() => (last.imports ? followImports(back, true) : false));
    } else {
      void change('Couldn’t undo', () => api.trashEntries(project.id, last.paths), {
        guess: (listings) => without(listings, last.paths),
      });
    }
  }

  /** Files and folders dropped from Finder, copied into the folder (a folder with everything inside it). */
  async function importDropped(entries: FileSystemEntry[], dir: string) {
    if (dir) toggle(dir, true);
    const made: string[] = [];
    try {
      for (const entry of entries) made.push(...(await importEntry(entry, dir)));
    } catch (e) {
      notify.error('Couldn’t copy the dropped files', e);
    }
    refresh();
    if (made.length) {
      undo.current = [...undo.current.slice(-49), { kind: 'create', paths: made }];
      select(made[0] ?? '');
    }
  }

  /** One dropped entry; resolves to the top path it made (a folder counts once, undo trashes it whole). */
  async function importEntry(entry: FileSystemEntry, dir: string): Promise<string[]> {
    if (entry.isFile) {
      const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail));
      return [await api.importFile(project.id, dir, file.name, new Uint8Array(await file.arrayBuffer()))];
    }
    const top = await api.importFolder(project.id, dir, entry.name);
    const children = await new Promise<FileSystemEntry[]>((ok, fail) => {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      const all: FileSystemEntry[] = [];
      // readEntries returns its results in batches until it gives an empty one.
      const next = () =>
        reader.readEntries((batch) => {
          if (batch.length === 0) ok(all);
          else {
            all.push(...batch);
            next();
          }
        }, fail);
      next();
    });
    for (const child of children) await importEntry(child, top);
    return [top];
  }

  /** A drag over a row or the tree: where it would land, highlighted; a closed folder opens after a moment. */
  function dragOver(event: DragEvent, dir: string) {
    const types = event.dataTransfer.types;
    const ours = types.includes(ENTRIES_DRAG);
    if (!ours && !types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = ours && !event.altKey ? 'move' : 'copy';
    if (dropDir !== dir) {
      setDropDir(dir);
      clearTimeout(openTimer.current);
      if (dir && !expanded.has(dir)) openTimer.current = window.setTimeout(() => toggle(dir, true), 700);
    }
  }

  function drop(event: DragEvent, dir: string) {
    clearTimeout(openTimer.current);
    setDropDir(null);
    const data = event.dataTransfer.getData(ENTRIES_DRAG);
    if (data) {
      event.preventDefault();
      event.stopPropagation();
      const paths: unknown = JSON.parse(data);
      if (Array.isArray(paths))
        place(
          paths.filter((p): p is string => typeof p === 'string'),
          dir,
          event.altKey,
        );
      return;
    }
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    // Entries must be taken during the event: the drop's items are gone afterwards.
    const entries = [...event.dataTransfer.items]
      .filter((item) => item.kind === 'file')
      .map((item) => item.webkitGetAsEntry())
      .filter((entry): entry is FileSystemEntry => entry !== null);
    void importDropped(entries, dir);
  }

  function openInItems(path: string, dir: boolean): MenuItem[] {
    return [
      ...(dir
        ? []
        : [
            {
              label: editor ?? 'Default editor',
              icon: ArrowSquareOutIcon,
              onSelect: () => void run(() => api.openInEditor(project.id, path)),
            },
            {
              label: 'Default app',
              icon: ArrowSquareOutIcon,
              onSelect: () => void run(() => api.openWithDefault(project.id, path)),
            },
          ]),
      ...(dir && editor
        ? [
            {
              label: editor,
              icon: ArrowSquareOutIcon,
              onSelect: () => void run(() => api.openInEditor(project.id, path)),
            },
          ]
        : []),
      {
        label: 'Terminal',
        icon: TerminalWindowIcon,
        onSelect: () => void run(() => api.openInTerminal(project.id, dir ? path : parentOf(path))),
      },
    ];
  }

  function menu(event: ReactMouseEvent, entry: FileEntry) {
    if (!root) return;
    if (!picked.has(entry.path)) select(entry.path);
    openMenu(event, entryItems(entry, root));
  }

  /** An entry's menu, as VS Code's explorer: new, clipboard, copy its path, open it elsewhere, rename, delete. */
  function entryItems(entry: FileEntry, root: string): MenuItem[] {
    const targets = targetsOf(entry.path);
    const absolute = `${root}/${entry.path}`;
    const canPaste = clipboard?.projectId === project.id;
    const item = (
      label: string,
      icon: IconComponent,
      onSelect: () => void,
      keys?: string,
    ): Exclude<MenuItem, 'separator'> => ({
      label,
      icon,
      onSelect,
      shortcut: keys ? shortcutLabel(keys) : undefined,
    });
    return [
      item('New file', FilePlusIcon, () => startNew(entry, false)),
      item('New folder', FolderPlusIcon, () => startNew(entry, true)),
      'separator',
      item(
        targets.length > 1 ? `Copy ${targets.length} items` : 'Copy',
        CopyIcon,
        () => copyTo(targets, false),
        'mod+c',
      ),
      item(
        targets.length > 1 ? `Cut ${targets.length} items` : 'Cut',
        ScissorsIcon,
        () => copyTo(targets, true),
        'mod+x',
      ),
      ...(canPaste ? [item('Paste', ClipboardIcon, () => paste(entry), 'mod+v')] : []),
      item(
        'Duplicate',
        CopySimpleIcon,
        () =>
          void change('Couldn’t duplicate', () => api.duplicateEntry(project.id, entry.path), {
            pick: (r) => (typeof r === 'string' ? r : undefined),
            record: (r) => (typeof r === 'string' ? { kind: 'create', paths: [r] } : null),
          }),
        'mod+d',
      ),
      'separator',
      item('Copy path', LinkIcon, () => void navigator.clipboard.writeText(absolute), 'mod+alt+c'),
      item('Copy relative path', LinkIcon, () => void navigator.clipboard.writeText(entry.path), 'mod+alt+shift+c'),
      item('Copy name', LinkIcon, () => void navigator.clipboard.writeText(entry.name)),
      'separator',
      ...(entry.dir ? [] : [item('Open', BrowserIcon, () => onOpenFile(entry.path, { pin: true }))]),
      ...(/\.html?$/i.test(entry.name) ? [item('Open in browser', GlobeIcon, () => void openServed(entry.path))] : []),
      ...(entry.dir
        ? [item('Open in terminal', TerminalWindowIcon, () => onTerminal(null, entry.name, entry.path))]
        : []),
      { label: 'Open in', icon: ArrowSquareOutIcon, submenu: openInItems(entry.path, entry.dir) },
      ...compareMenu(root, entry, pickedFiles(entry.path), onCompare),
      item(
        isMac ? 'Reveal in Finder' : 'Show in Files',
        FolderOpenIcon,
        () => void revealItemInDir(absolute),
        'mod+alt+r',
      ),
      'separator',
      { ...item('Rename', PencilSimpleIcon, () => setEditing({ kind: 'rename', path: entry.path })), shortcut: '↩' },
      {
        ...item(
          targets.length > 1 ? `Delete ${targets.length} items` : 'Delete',
          TrashIcon,
          () => void remove(targets),
          'mod+backspace',
        ),
        danger: true,
      },
    ];
  }

  /** The tree's empty space: the folder itself. */
  function rootMenu(event: ReactMouseEvent) {
    if (!root || event.target !== event.currentTarget) return;
    const canPaste = clipboard?.projectId === project.id;
    openMenu(event, [
      { label: 'New file', icon: FilePlusIcon, onSelect: () => startNew(null, false) },
      { label: 'New folder', icon: FolderPlusIcon, onSelect: () => startNew(null, true) },
      ...(canPaste
        ? [{ label: 'Paste', icon: ClipboardIcon, shortcut: shortcutLabel('mod+v'), onSelect: () => paste(null) }]
        : []),
      'separator',
      {
        label: isMac ? 'Reveal in Finder' : 'Show in Files',
        icon: FolderOpenIcon,
        onSelect: () => void revealItemInDir(root),
      },
      { label: 'Open in terminal', icon: TerminalWindowIcon, onSelect: () => onTerminal(null, 'Terminal') },
      {
        label: 'Open in Terminal.app',
        icon: TerminalWindowIcon,
        onSelect: () => void run(() => api.openInTerminal(project.id, '')),
      },
    ]);
  }

  /** An HTML file over http, from AVA's small server, in a browser tab. */
  async function openServed(path: string) {
    try {
      onBrowser(await serveFile(project.id, path), baseName(path));
    } catch (e) {
      notify.error('Couldn’t open it in the browser', e);
    }
  }

  function commitName(value: string) {
    const current = editing;
    setEditing(null);
    tree.current?.focus();
    const name = value.trim();
    if (!current || !name) return;
    if (current.kind === 'rename') {
      if (name === baseName(current.path)) return;
      const dir = parentOf(current.path);
      const path = dir ? `${dir}/${name}` : name;
      void change(`Couldn’t rename ${baseName(current.path)}`, () => api.renameEntry(project.id, current.path, name), {
        pick: (r) => (typeof r === 'string' ? r : undefined),
        record: (r) =>
          typeof r === 'string' && r !== current.path ? { kind: 'move', moves: [[current.path, r]] } : null,
        guess: (listings) => {
          const entry = entryAt(listings, current.path);
          return entry ? withEntry(without(listings, [current.path]), { ...entry, name, path }) : listings;
        },
      });
    } else {
      const path = current.dir ? `${current.dir}/${name}` : name;
      void change(
        current.folder ? 'Couldn’t create the folder' : 'Couldn’t create the file',
        () => api.createEntry(project.id, current.dir, name, current.folder),
        {
          pick: (r) => {
            if (typeof r !== 'string') return undefined;
            if (!current.folder) onOpenFile(r, { pin: true });
            return r;
          },
          record: (r) => (typeof r === 'string' ? { kind: 'create', paths: [r] } : null),
          guess: (listings) => withEntry(listings, { name, path, dir: current.folder, symlink: false }),
        },
      );
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      setFilter((f) => f ?? '');
      return;
    }
    const at = rows.findIndex((r) => r.entry.path === selected);
    const row = rows[at];
    const move = (i: number) => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (!next) return;
      select(next.entry.path);
      tree.current?.querySelector(`[data-path="${CSS.escape(next.entry.path)}"]`)?.scrollIntoView({ block: 'nearest' });
    };
    const mod = event.metaKey || event.ctrlKey;
    if (editing) return;
    if (row && root && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      // The selected row's menu, under its name.
      const box = tree.current?.querySelector(`[data-path="${CSS.escape(row.entry.path)}"]`)?.getBoundingClientRect();
      if (box) openMenuAt(box.left + 24, box.bottom, entryItems(row.entry, root));
    } else if (row && (event.key === 'Enter' || event.key === 'F2') && !mod) {
      // As VS Code on a Mac: Enter renames, ⌘↓ opens.
      setEditing({ kind: 'rename', path: row.entry.path });
    } else if (row && mod && event.key === 'ArrowDown') open(row.entry);
    else if (row && mod && event.key === 'Backspace') void remove(targetsOf(row.entry.path));
    else if (mod && !event.shiftKey && event.key.toLowerCase() === 'z') void undoLast();
    else if (mod && !event.shiftKey && event.key.toLowerCase() === 'a')
      setPicked(new Set(rows.map((r) => r.entry.path)));
    else if (row && mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'c')
      copyTo(targetsOf(row.entry.path), false);
    else if (row && mod && event.key.toLowerCase() === 'x') copyTo(targetsOf(row.entry.path), true);
    else if (mod && event.key.toLowerCase() === 'v') paste(row?.entry ?? null);
    else if (row && mod && event.key.toLowerCase() === 'd')
      void change('Couldn’t duplicate', () => api.duplicateEntry(project.id, row.entry.path), {
        pick: (r) => (typeof r === 'string' ? r : undefined),
        record: (r) => (typeof r === 'string' ? { kind: 'create', paths: [r] } : null),
      });
    else if (row && mod && event.altKey && event.code === 'KeyC')
      void navigator.clipboard.writeText(event.shiftKey ? row.entry.path : `${root}/${row.entry.path}`);
    else if (row && mod && event.altKey && event.code === 'KeyR') void revealItemInDir(`${root}/${row.entry.path}`);
    else if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at < 0 ? rows.length - 1 : at - 1);
    else if (event.key === 'ArrowRight' && row?.entry.dir) {
      if (expanded.has(row.entry.path)) move(at + 1);
      else toggle(row.entry.path, true);
    } else if (event.key === 'ArrowLeft' && row) {
      if (row.entry.dir && expanded.has(row.entry.path)) toggle(row.entry.path, false);
      else {
        const parent = row.entry.path.split('/').slice(0, -1).join('/');
        if (parent) move(rows.findIndex((r) => r.entry.path === parent));
      }
    } else if (event.key === ' ' && row) {
      if (row.entry.dir) toggle(row.entry.path);
      else onOpenFile(row.entry.path);
    } else return;
    event.preventDefault();
  }

  function resize(event: ReactPointerEvent<HTMLDivElement>) {
    const startX = event.clientX;
    const startWidth = width;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const onMove = (e: PointerEvent) => {
      const moved = side === 'left' ? e.clientX - startX : startX - e.clientX;
      const next = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, startWidth + moved));
      setWidth(next);
      localStorage.setItem('ava.explorer.width', String(next));
    };
    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
  }

  const rootListing = listings.get('');

  return (
    <aside
      aria-label="Files"
      style={{ width }}
      className={`relative mr-2 mb-0.5 flex shrink-0 animate-slide-in flex-col rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)] ${
        side === 'right' ? 'ml-1' : ''
      }`}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the file explorer"
        onPointerDown={resize}
        onDoubleClick={() => {
          setWidth(300);
          localStorage.removeItem('ava.explorer.width');
        }}
        className={`absolute inset-y-0 z-10 w-2 cursor-col-resize hover:bg-accent/30 ${side === 'left' ? '-right-[7px]' : '-left-[7px]'}`}
      />

      {root && (
        <div className="px-2 pt-2 pb-1">
          <Tabs
            label="Explorer"
            value={view}
            options={[
              { id: 'files', label: 'Files', icon: FilesIcon },
              { id: 'changes', label: changeCount ? `Changes ${changeCount}` : 'Changes', icon: GitDiffIcon },
              { id: 'search', label: 'Search', icon: MagnifyingGlassIcon },
              { id: 'run', label: 'Run', icon: PlayIcon },
              { id: 'tests', label: 'Tests', icon: FlaskIcon },
              { id: 'debug', label: 'Debug', icon: BugIcon },
              { id: 'problems', label: 'Problems', icon: WarningIcon },
              { id: 'docker', label: 'Docker', icon: DockerIcon },
            ]}
            onChange={show}
            compact
          />
        </div>
      )}

      <div className={`h-8 shrink-0 items-center gap-2 pr-1.5 pl-3.5 ${view === 'docker' ? 'hidden' : 'flex'}`}>
        <span className="max-w-[60%] shrink-0 truncate text-xs font-semibold" title={root ?? undefined}>
          {root ? baseName(root) : 'Files'}
        </span>
        {status?.branch && (
          <span className="flex min-w-0 items-center gap-1 font-mono text-[11px] text-faint" title={status.branch}>
            <GitBranchIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{status.branch}</span>
          </span>
        )}
        {root && (
          <span className="ml-auto flex shrink-0 items-center">
            {view === 'files' && (
              <>
                <IconButton label="Filter files" size="sm" onClick={() => setFilter((f) => (f === null ? '' : null))}>
                  <MagnifyingGlassIcon />
                </IconButton>
                <IconButton label="Collapse folders" size="sm" onClick={() => setExpanded(new Set())}>
                  <ArrowsInLineVerticalIcon />
                </IconButton>
              </>
            )}
            <IconButton label="Reload" size="sm" onClick={refresh}>
              <ArrowClockwiseIcon />
            </IconButton>
          </span>
        )}
      </div>

      {view === 'docker' && (
        <DockerPanel
          projectId={project.id}
          onTerminal={(command, title) => onTerminal(command, title)}
          onBrowser={onBrowser}
          onOpenFile={(path) => onOpenFile(path, { pin: true })}
          onDashboard={onDocker}
        />
      )}

      {view === 'run' && root && (
        <RunPanel project={project} onRun={(command, title, dir) => onTerminal(command, title, dir || null)} />
      )}

      {view === 'tests' && root && (
        <TestPanel project={project} onOpenFile={(path, line) => onOpenFile(path, { pin: true, line })} />
      )}

      {view === 'debug' && root && (
        <DebugPanel
          project={project}
          activeFile={activeFile}
          onOpenFile={(path, line) => onOpenFile(path, { pin: true, line })}
        />
      )}

      {view === 'problems' && root && <ProblemsPanel project={project} root={root} onOpenFile={onOpenFile} />}

      {view === 'search' && root && (
        <SearchPanel project={project} focus={focusSearch} onOpenFile={onOpenFile} openFiles={openFiles} />
      )}

      {view === 'changes' && root && (
        <SourceControl
          project={project}
          actions={actions}
          refreshKey={status}
          onChanged={refresh}
          pickBranch={request?.branches ? request.at : null}
          showGraph={request?.graph ? request.at : null}
          onOpenChanges={onOpenChanges}
          onOpenCommit={onOpenCommit}
          onOpenMerge={onOpenMerge}
          onOpenFile={(path) => onOpenFile(path, { pin: true })}
          onMenu={(event, path) => menu(event, { name: baseName(path), path, dir: false, symlink: false })}
        />
      )}

      {view === 'files' && filter !== null && (
        <div className="relative mx-2 mb-1.5">
          <input
            autoFocus
            aria-label="Filter the open folders"
            placeholder="Filter open folders"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setFilter(null);
                tree.current?.focus();
              } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
                // Into the matches, as in VS Code: Enter opens the first file that matches.
                e.preventDefault();
                const first = rows.find((r) => !r.entry.dir && r.entry.name.toLowerCase().includes(query)) ?? rows[0];
                if (!first) return;
                select(first.entry.path);
                if (e.key === 'Enter' && !first.entry.dir) onOpenFile(first.entry.path, { pin: true });
                else tree.current?.focus();
              }
            }}
            className="h-7 w-full rounded-control border border-border-strong bg-panel px-2 pr-7 text-xs outline-none placeholder:text-faint focus:border-accent focus:ring-3 focus:ring-accent/20"
          />
          <button
            type="button"
            aria-label="Clear the filter"
            onClick={() => setFilter(null)}
            className="absolute top-1/2 right-1.5 -translate-y-1/2 text-faint hover:text-foreground"
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      )}

      {!root && (
        <div className="flex flex-col items-start gap-2 px-3 py-2">
          <p className="text-xs text-muted">Choose the project’s folder to browse its files.</p>
          <Button onClick={() => void actions.pickProjectPath(project.id)}>Choose folder</Button>
        </div>
      )}
      {rootListing && !Array.isArray(rootListing) && rootListing !== 'loading' && (
        <p className="px-3 py-2 text-xs text-danger">{rootListing.error}</p>
      )}

      {view === 'files' && root && (
        <div
          ref={tree}
          role="tree"
          aria-label={baseName(root)}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onContextMenu={rootMenu}
          onDragOver={(e) => dragOver(e, '')}
          onDragLeave={(e) => {
            if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) {
              clearTimeout(openTimer.current);
              setDropDir(null);
            }
          }}
          onDrop={(e) => drop(e, '')}
          className={`min-h-0 flex-1 overflow-auto px-1.5 pb-2 outline-none ${dropDir === '' ? 'bg-accent/5 ring-1 ring-accent/40 ring-inset' : ''}`}
        >
          {editing?.kind === 'new' && editing.dir === '' && (
            <NameInput depth={0} folder={editing.folder} initial="" onDone={commitName} />
          )}
          {rows.map(({ entry, depth }) => {
            const isOpen = entry.dir && expanded.has(entry.path);
            const listing = entry.dir ? listings.get(entry.path) : undefined;
            const mark = decorations(entry);
            return (
              <Fragment key={entry.path}>
                <div
                  role="treeitem"
                  data-path={entry.path}
                  aria-level={depth + 1}
                  aria-expanded={entry.dir ? isOpen : undefined}
                  aria-selected={picked.has(entry.path) || selected === entry.path}
                  tabIndex={-1}
                  title={entry.path}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey) {
                      // ⌘-click: one more row (or one less), nothing opens.
                      setPicked((set) => {
                        const next = new Set(set);
                        if (next.has(entry.path)) next.delete(entry.path);
                        else next.add(entry.path);
                        return next;
                      });
                      setSelected(entry.path);
                      anchor.current = entry.path;
                      return;
                    }
                    if (e.shiftKey && anchor.current) {
                      // ⇧-click: every row from the last one clicked.
                      const from = rows.findIndex((r) => r.entry.path === anchor.current);
                      const to = rows.findIndex((r) => r.entry.path === entry.path);
                      if (from >= 0 && to >= 0) {
                        const [a, b] = from < to ? [from, to] : [to, from];
                        setPicked(new Set(rows.slice(a, b + 1).map((r) => r.entry.path)));
                        setSelected(entry.path);
                        return;
                      }
                    }
                    select(entry.path);
                    if (entry.dir) toggle(entry.path);
                    else onOpenFile(entry.path);
                  }}
                  onDoubleClick={() => !entry.dir && open(entry)}
                  onContextMenu={(e) => menu(e, entry)}
                  draggable
                  onDragStart={(e) => {
                    const paths = targetsOf(entry.path);
                    e.dataTransfer.setData(ENTRIES_DRAG, JSON.stringify(paths));
                    // One file also opens in the editor where it is dropped.
                    if (paths.length === 1 && !entry.dir) e.dataTransfer.setData(FILE_DRAG, entry.path);
                    e.dataTransfer.effectAllowed = 'copyMove';
                  }}
                  onDragEnd={() => setDropDir(null)}
                  onDragOver={(e) => dragOver(e, entry.dir ? entry.path : parentOf(entry.path))}
                  onDrop={(e) => drop(e, entry.dir ? entry.path : parentOf(entry.path))}
                  style={{ paddingLeft: depth * 12 + 6 }}
                  className={`flex h-row-tree cursor-pointer items-center gap-1.5 rounded-[7px] pr-2 text-[13px] ${
                    picked.has(entry.path) || selected === entry.path ? 'bg-accent-soft' : 'hover:bg-hover'
                  } ${dropDir !== null && dropDir !== '' && (entry.path === dropDir || entry.path.startsWith(`${dropDir}/`)) ? 'bg-accent/10' : ''}`}
                >
                  {entry.dir ? (
                    <CaretRightIcon
                      className={`size-3.5 shrink-0 text-faint transition-transform duration-100 ${isOpen ? 'rotate-90' : ''}`}
                    />
                  ) : (
                    <span className="size-3.5 shrink-0" />
                  )}
                  <EntryIcon entry={entry} open={Boolean(isOpen)} loading={listing === 'loading'} />
                  {editing?.kind === 'rename' && editing.path === entry.path ? (
                    <NameField initial={entry.name} onDone={commitName} />
                  ) : (
                    <span className={`min-w-0 flex-1 truncate ${mark.tone}`}>{entry.name}</span>
                  )}
                  {mark.letter && (
                    <span className={`shrink-0 text-[10px] font-semibold ${mark.tone}`}>{mark.letter}</span>
                  )}
                  {!mark.letter && mark.dot && <span className={`size-1.5 shrink-0 rounded-full ${mark.dot}`} />}
                </div>
                {editing?.kind === 'new' && editing.dir === entry.path && isOpen && (
                  <NameInput depth={depth + 1} folder={editing.folder} initial="" onDone={commitName} />
                )}
              </Fragment>
            );
          })}
          {query && rows.length === 0 && <p className="px-3 py-2 text-xs text-muted">No open file matches.</p>}
        </div>
      )}
      {view === 'files' && root && (
        <SideSection
          title="Outline"
          detail={outlineOpen && activeFile ? baseName(activeFile) : null}
          open={outlineOpen}
          onToggle={toggleOutline}
        >
          <Outline file={activeFile} />
        </SideSection>
      )}
      {view === 'files' && root && (
        <SideSection
          title="Timeline"
          detail={timelineOpen && activeFile ? baseName(activeFile) : null}
          open={timelineOpen}
          onToggle={toggleTimeline}
        >
          <Timeline projectId={project.id} file={activeFile} refreshKey={status} onOpenCommit={onOpenCommit} />
        </SideSection>
      )}
    </aside>
  );
}

const TONES: Record<string, { tone: string; dot: string }> = {
  M: { tone: 'text-warning', dot: 'bg-warning' },
  A: { tone: 'text-success', dot: 'bg-success' },
  U: { tone: 'text-success', dot: 'bg-success' },
  R: { tone: 'text-success', dot: 'bg-success' },
  D: { tone: 'text-danger', dot: 'bg-danger' },
  C: { tone: 'text-danger', dot: 'bg-danger' },
};

/** Conflicts first, then changes, then new files: what a folder shows of what is inside it. */
const PRIORITY = ['C', 'D', 'M', 'R', 'A', 'U'];

type Mark = { tone: string; letter: string | null; dot: string | null };

function decorate(status: GitStatus | null): (entry: FileEntry) => Mark {
  const files = Object.entries(status?.files ?? {});
  const ignored = status?.ignored ?? [];
  return (entry) => {
    if (
      ignored.some((i) => i === entry.path || i === `${entry.path}/` || (i.endsWith('/') && entry.path.startsWith(i)))
    )
      return { tone: 'text-faint', letter: null, dot: null };
    const own = status?.files[entry.path];
    if (own && !entry.dir) return { tone: TONES[own]?.tone ?? '', letter: own, dot: null };
    if (!entry.dir) return { tone: '', letter: null, dot: null };
    const inside = files
      .filter(([path]) => path === entry.path || path.startsWith(`${entry.path}/`))
      .map(([, letter]) => letter);
    const worst = PRIORITY.find((l) => inside.includes(l));
    if (!worst) return { tone: '', letter: null, dot: null };
    // An untracked folder is new as a whole; a folder with changes inside gets a dot.
    if (own) return { tone: TONES[own]?.tone ?? '', letter: own, dot: null };
    return { tone: TONES[worst]?.tone ?? '', letter: null, dot: TONES[worst]?.dot ?? null };
  };
}

const CODE =
  /\.(tsx?|jsx?|mjs|cjs|rs|py|go|rb|java|kt|swift|c|cc|cpp|h|hpp|cs|php|vue|svelte|astro|css|scss|html|sql|lua)$/i;
const IMAGE = /\.(png|jpe?g|gif|svg|webp|ico|avif|bmp)$/i;
const TEXT = /\.(md|mdx|txt|rst|adoc)$/i;
const CONFIG = /(\.(toml|ya?ml|ini|conf|env.*)|^\.[\w.-]+|config\.\w+)$/i;
const LOCK = /(\.lock|-lock\.(json|ya?ml))$/i;

function EntryIcon({ entry, open, loading }: { entry: FileEntry; open: boolean; loading: boolean }) {
  const className = `size-4 shrink-0 text-muted ${loading ? 'animate-pulse' : ''}`;
  if (entry.dir) return <FolderIcon name={entry.name} open={open} className={className} />;
  return <FileIcon name={entry.name} className={className} />;
}

/** A folder's icon: Material Icon Theme's for its name, or a plain folder. */
export function FolderIcon({ name, open, className = 'size-4' }: { name: string; open: boolean; className?: string }) {
  const url = useIconUrl(name, 'folder', open);
  if (url) return <img src={url} alt="" draggable={false} className={`shrink-0 ${className}`} />;
  return open ? (
    <FolderOpenIcon className={`shrink-0 ${className}`} />
  ) : (
    <PlainFolderIcon className={`shrink-0 ${className}`} />
  );
}

/** A file's icon, from its name. */
export function FileIcon({ name, className = 'size-4' }: { name: string; className?: string }) {
  const url = useIconUrl(name, 'file');
  if (url) return <img src={url} alt="" draggable={false} className={`shrink-0 ${className}`} />;
  return <MinimalFileIcon name={name} className={`shrink-0 text-muted ${className}`} />;
}

/** Plain file icons, for the `minimal` icon theme (Lucide's where getnothing has no such file). */
function MinimalFileIcon({ name, className }: { name: string; className: string }) {
  if (LOCK.test(name)) return <FileLockIcon className={className} />;
  if (/\.json$/i.test(name)) return <FileCodeIcon className={className} />;
  if (CODE.test(name)) return <FileCodeIcon className={className} />;
  if (IMAGE.test(name)) return <FileImageIcon className={className} />;
  if (TEXT.test(name)) return <FileTextIcon className={className} />;
  if (/\.(sh|zsh|bash|fish)$/i.test(name)) return <FileTerminal className={className} />;
  if (CONFIG.test(name)) return <FileCog className={className} />;
  return <PlainFileIcon className={className} />;
}

function stored(key: string): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return new Set(Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
}

/** A new file or folder's row while its name is typed. */
function NameInput({
  depth,
  folder,
  initial,
  onDone,
}: {
  depth: number;
  folder: boolean;
  initial: string;
  onDone: (name: string) => void;
}) {
  return (
    <div style={{ paddingLeft: depth * 12 + 6 }} className="flex h-row-tree items-center gap-1.5 pr-2 text-[13px]">
      <span className="size-3.5 shrink-0" />
      {folder ? (
        <PlainFolderIcon className="size-4 shrink-0 text-muted" />
      ) : (
        <PlainFileIcon className="size-4 shrink-0 text-muted" />
      )}
      <NameField initial={initial} onDone={onDone} />
    </div>
  );
}

/** The name, in place: Enter keeps it, Escape or leaving drops it. A rename selects the name without its extension. */
function NameField({ initial, onDone }: { initial: string; onDone: (name: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    input.focus();
    const dot = initial.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);
  const finish = (value: string) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  return (
    <input
      ref={ref}
      aria-label="Name"
      defaultValue={initial}
      spellCheck={false}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(e.currentTarget.value);
        if (e.key === 'Escape') finish(initial);
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
      className="h-5 min-w-0 flex-1 rounded-sm border border-accent bg-window px-1 text-[13px] outline-none"
    />
  );
}
