import { CaretRightIcon, LockIcon } from '@getnothing/icons';
import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener';
import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { VaultNote } from '@/lib/api';
import { FILE_MANAGER } from '@/lib/platform';

import { FileIcon, FolderIcon } from './FileExplorer';
import { type MenuItem, useOverlay } from './Overlay';

/** A row of the tree, for its menu: a note (its path ends in `.md`) or a folder. */
export type NoteRow = { path: string; name: string; folder: boolean };

/**
 * A note's or a folder's menu, as Obsidian's file explorer: open it, here or in Obsidian, copy a link to it or its
 * path, show it in Finder. `root` is the folder the tree's paths start from, on disk.
 */
export function noteMenu(root: string, row: NoteRow, onOpen: (path: string) => void): MenuItem[] {
  const absolute = `${root}/${row.path}`;
  const copy = (text: string) => () => void navigator.clipboard.writeText(text);
  return [
    ...(row.folder
      ? []
      : [
          { label: 'Open', onSelect: () => onOpen(row.path) },
          {
            label: 'Open in Obsidian',
            onSelect: () => void openUrl(`obsidian://open?path=${encodeURIComponent(absolute)}`),
          },
          'separator' as const,
          { label: 'Copy wikilink', hint: `[[${row.name}]]`, onSelect: copy(`[[${row.name}]]`) },
        ]),
    { label: 'Copy path', onSelect: copy(absolute) },
    { label: 'Copy relative path', onSelect: copy(row.path) },
    'separator',
    { label: `Show in ${FILE_MANAGER}`, onSelect: () => void revealItemInDir(absolute) },
  ];
}

type Folder = { kind: 'folder'; path: string; name: string; children: Entry[] };
type Leaf = { kind: 'note'; path: string; name: string; note: VaultNote };
type Entry = Folder | Leaf;

/** The vault's top folders in the order agents read them (AGENTS.md); others follow, alphabetically. */
const ORDER = ['shared', 'projects', 'journal', 'inbox', 'agents', 'research', 'skills', '_meta'];

const byName = (a: Entry, b: Entry) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/** Folders first, then notes, each sorted; the top level in the vault's own order, the current project's folder first. */
function build(notes: VaultNote[], pinned: string | null): Folder {
  const root: Folder = { kind: 'folder', path: '', name: '', children: [] };
  for (const note of notes) {
    const parts = note.path.split('/');
    let at = root;
    parts.slice(0, -1).forEach((name, i) => {
      const path = parts.slice(0, i + 1).join('/');
      let next = at.children.find((c): c is Folder => c.kind === 'folder' && c.name === name);
      if (!next) {
        next = { kind: 'folder', path, name, children: [] };
        at.children.push(next);
      }
      at = next;
    });
    at.children.push({ kind: 'note', path: note.path, name: note.title, note });
  }
  const finish = (folder: Folder) => {
    for (const child of folder.children) if (child.kind === 'folder') finish(child);
    folder.children.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      if (a.kind === 'folder') {
        if (a.path === pinned) return -1;
        if (b.path === pinned) return 1;
        if (!folder.path) {
          const [i, j] = [ORDER.indexOf(a.name), ORDER.indexOf(b.name)];
          if (i !== j) return (i < 0 ? ORDER.length : i) - (j < 0 ? ORDER.length : j);
        }
      }
      // MEMORY.md is each folder's index: first among its notes.
      if (a.kind === 'note' && b.kind === 'note') {
        const [x, y] = [a.name === 'MEMORY', b.name === 'MEMORY'];
        if (x !== y) return x ? -1 : 1;
      }
      return byName(a, b);
    });
  };
  finish(root);
  return root;
}

const ancestors = (path: string) => {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
};

function stored(key: string): Set<string> | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    return Array.isArray(value) ? new Set(value.filter((v): v is string => typeof v === 'string')) : null;
  } catch {
    return null;
  }
}

type Row = { entry: Entry; depth: number };

/**
 * The notes of the vault as folders that fold and unfold, drawn and driven like the Code tab's explorer (arrows move,
 * ← and → fold and unfold, Enter opens), the open folders remembered across visits. The pinned folder (the current
 * project's) comes first and starts open. A filter shows only the notes that match, their folders open.
 */
export function NoteTree({
  notes,
  selected,
  onSelect,
  pinned = null,
  expandAll = false,
  filter = '',
  storageKey,
  readOnly = () => false,
  label,
  collapse = 0,
  menu,
}: {
  notes: VaultNote[];
  selected: string | null;
  onSelect: (path: string) => void;
  /** A folder to put first and open when the state has never been saved. */
  pinned?: string | null;
  /** Every folder starts open when the state has never been saved. */
  expandAll?: boolean;
  filter?: string;
  storageKey: string;
  /** Notes drawn with a lock. */
  readOnly?: (path: string) => boolean;
  label: string;
  /** Bumped by the panel's “Collapse folders” button: every folder closes. */
  collapse?: number;
  /** A row's menu: on a right click, the context-menu key or Shift+F10. */
  menu?: (row: NoteRow) => MenuItem[];
}) {
  const { openMenu, openMenuAt } = useOverlay();
  const rowOf = (entry: Entry): NoteRow => ({ path: entry.path, name: entry.name, folder: entry.kind === 'folder' });
  const query = filter.trim().toLowerCase();
  const shown = useMemo(
    () => (query ? notes.filter((n) => n.path.toLowerCase().includes(query)) : notes),
    [notes, query],
  );
  const root = useMemo(() => build(shown, pinned), [shown, pinned]);
  const [open, setOpen] = useState<Set<string>>(
    () =>
      stored(storageKey) ??
      new Set(
        expandAll
          ? notes.flatMap((n) => ancestors(n.path))
          : [
              'shared',
              ...(pinned
                ? [
                    ...ancestors(`${pinned}/x`),
                    ...notes.flatMap((n) => (n.path.startsWith(`${pinned}/`) ? ancestors(n.path) : [])),
                  ]
                : []),
            ],
      ),
  );
  // The row the keys move from: the open note until another row is clicked or reached with the arrows.
  const [cursor, setCursor] = useState<string | null>(selected);
  const [seen, setSeen] = useState({ selected, collapse });
  if (seen.selected !== selected || seen.collapse !== collapse) {
    // A note picked elsewhere (a link, the graph, ⌘O) shows its place in the tree; the collapse button closes all.
    setSeen({ selected, collapse });
    if (seen.collapse !== collapse) setOpen(new Set());
    else if (selected) {
      setCursor(selected);
      const wanted = ancestors(selected);
      if (!wanted.every((f) => open.has(f))) setOpen(new Set([...open, ...wanted]));
    }
  }
  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify([...open]));
  }, [open, storageKey]);
  const tree = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selected) return;
    tree.current
      ?.querySelector<HTMLElement>(`[data-path="${CSS.escape(selected)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const forced = query !== '';
  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (folder: Folder, depth: number) => {
      for (const entry of folder.children) {
        out.push({ entry, depth });
        if (entry.kind === 'folder' && (forced || open.has(entry.path))) walk(entry, depth + 1);
      }
    };
    walk(root, 0);
    return out;
  }, [root, open, forced]);

  const setFolder = (path: string, value?: boolean) =>
    setOpen((now) => {
      const next = new Set(now);
      if (value ?? !next.has(path)) next.add(path);
      else next.delete(path);
      return next;
    });

  function onKeyDown(event: KeyboardEvent) {
    const at = rows.findIndex((r) => r.entry.path === cursor);
    const row = rows[at];
    const move = (i: number) => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (!next) return;
      setCursor(next.entry.path);
      tree.current
        ?.querySelector<HTMLElement>(`[data-path="${CSS.escape(next.entry.path)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    };
    if (row && menu && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      const box = tree.current
        ?.querySelector<HTMLElement>(`[data-path="${CSS.escape(row.entry.path)}"]`)
        ?.getBoundingClientRect();
      if (box) openMenuAt(box.left + 24, box.bottom, menu(rowOf(row.entry)));
    } else if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at < 0 ? 0 : at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(rows.length - 1);
    else if (event.key === 'ArrowRight' && row) {
      if (row.entry.kind === 'folder' && !forced) {
        if (open.has(row.entry.path)) move(at + 1);
        else setFolder(row.entry.path, true);
      }
    } else if (event.key === 'ArrowLeft' && row) {
      if (row.entry.kind === 'folder' && open.has(row.entry.path) && !forced) setFolder(row.entry.path, false);
      else {
        // To the folder holding it.
        const parent = ancestors(row.entry.path).pop();
        const i = rows.findIndex((r) => r.entry.path === parent);
        if (i >= 0) move(i);
      }
    } else if ((event.key === 'Enter' || event.key === ' ') && row) {
      if (row.entry.kind === 'folder') setFolder(row.entry.path);
      else onSelect(row.entry.path);
    } else return;
    event.preventDefault();
  }

  if (shown.length === 0)
    return <p className="px-3 py-2 text-xs text-faint">{query ? 'No note matches.' : 'No notes.'}</p>;
  return (
    <div
      ref={tree}
      role="tree"
      aria-label={label}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="group/tree min-h-0 flex-1 overflow-auto pb-2 outline-none"
    >
      {rows.map(({ entry, depth }) => {
        const isFolder = entry.kind === 'folder';
        const isOpen = isFolder && (forced || open.has(entry.path));
        const current = entry.path === selected;
        return (
          <div
            key={entry.path}
            role="treeitem"
            data-path={entry.path}
            aria-level={depth + 1}
            aria-expanded={isFolder ? isOpen : undefined}
            aria-selected={current}
            title={entry.path}
            onClick={() => {
              setCursor(entry.path);
              if (isFolder) setFolder(entry.path);
              else onSelect(entry.path);
            }}
            onContextMenu={(e) => {
              if (!menu) return;
              setCursor(entry.path);
              openMenu(e, menu(rowOf(entry)));
            }}
            style={{ paddingLeft: depth * 12 + 6 }}
            className={`flex h-6 cursor-pointer items-center gap-1.5 pr-2 text-[13px] ${
              current ? 'bg-active' : 'hover:bg-hover/70'
            } ${cursor === entry.path && !current ? 'group-focus-visible/tree:bg-hover' : ''}`}
          >
            {isFolder ? (
              <CaretRightIcon
                className={`size-3.5 shrink-0 text-faint transition-transform duration-100 ${isOpen ? 'rotate-90' : ''}`}
              />
            ) : (
              <span className="size-3.5 shrink-0" />
            )}
            <RowIcon entry={entry} open={isOpen} locked={readOnly(entry.path)} />
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          </div>
        );
      })}
    </div>
  );
}

function RowIcon({ entry, open, locked }: { entry: Entry; open: boolean; locked: boolean }) {
  if (entry.kind === 'folder') return <FolderIcon name={entry.name} open={open} className="size-4 text-muted" />;
  if (locked) return <LockIcon className="size-4 shrink-0 p-0.5 text-faint" />;
  return <FileIcon name={`${entry.name}.md`} className="size-4" />;
}

const MIN_WIDTH = 200;
const MAX_WIDTH = 520;
const WIDTH_KEY = 'ava.notes.width';

/** The notes' side panel, on the right as the Code tab's explorer is: resizable from its left edge, its width kept. */
export function NotesPanel({ label, children }: { label: string; children: ReactNode }) {
  const [width, setWidth] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || 280);
  function resize(event: ReactPointerEvent<HTMLDivElement>) {
    const startX = event.clientX;
    const startWidth = width;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const onMove = (e: PointerEvent) => {
      const next = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, startWidth + startX - e.clientX));
      setWidth(next);
      localStorage.setItem(WIDTH_KEY, String(next));
    };
    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
  }
  return (
    <aside aria-label={label} style={{ width }} className="relative flex shrink-0 flex-col border-l border-border">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the notes panel"
        onPointerDown={resize}
        onDoubleClick={() => {
          setWidth(280);
          localStorage.removeItem(WIDTH_KEY);
        }}
        className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-accent/30"
      />
      {children}
    </aside>
  );
}

const SHOWN_KEY = 'ava.notes.shown';

/** Whether the notes panel is shown, remembered as the Code tab remembers its explorer. */
export function useNotesPanel(): [boolean, () => void] {
  const [shown, setShown] = useState(() => localStorage.getItem(SHOWN_KEY) !== 'false');
  const toggle = () =>
    setShown((now) => {
      localStorage.setItem(SHOWN_KEY, String(!now));
      return !now;
    });
  return [shown, toggle];
}
