import { ChevronRight, Lock } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import type { VaultNote } from '@/lib/api';

import { FileIcon, FolderIcon } from './FileExplorer';

type Folder = { kind: 'folder'; path: string; name: string; count: number; children: Entry[] };
type Leaf = { kind: 'note'; path: string; name: string; note: VaultNote };
type Entry = Folder | Leaf;

/** The vault's top folders in the order agents read them (AGENTS.md); others follow, alphabetically. */
const ORDER = ['shared', 'projects', 'journal', 'inbox', 'agents', 'research', 'skills', '_meta'];

const byName = (a: Entry, b: Entry) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/** Folders first, then notes, each sorted; the top level in the vault's own order, the current project's folder first. */
function build(notes: VaultNote[], pinned: string | null): Folder {
  const root: Folder = { kind: 'folder', path: '', name: '', count: 0, children: [] };
  for (const note of notes) {
    const parts = note.path.split('/');
    let at = root;
    parts.slice(0, -1).forEach((name, i) => {
      const path = parts.slice(0, i + 1).join('/');
      let next = at.children.find((c): c is Folder => c.kind === 'folder' && c.name === name);
      if (!next) {
        next = { kind: 'folder', path, name, count: 0, children: [] };
        at.children.push(next);
      }
      at = next;
    });
    at.children.push({ kind: 'note', path: note.path, name: note.title, note });
  }
  const finish = (folder: Folder): number => {
    folder.count = folder.children.reduce((n, c) => n + (c.kind === 'folder' ? finish(c) : 1), 0);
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
    return folder.count;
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

/**
 * The notes of the vault as folders: collapsible, with their counts, remembered across visits. The pinned folder (the
 * current project's) comes first and starts open. A filter shows only the notes that match, their folders open.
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
}) {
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
  // A note picked elsewhere (a link, the graph) shows its place in the tree.
  useEffect(() => {
    if (!selected) return;
    setOpen((now) => {
      const wanted = ancestors(selected);
      return wanted.every((f) => now.has(f)) ? now : new Set([...now, ...wanted]);
    });
  }, [selected]);
  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify([...open]));
  }, [open, storageKey]);
  const toggle = (path: string) =>
    setOpen((now) => {
      const next = new Set(now);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  if (shown.length === 0)
    return <p className="px-3 py-2 text-xs text-faint">{query ? 'No note matches.' : 'No notes.'}</p>;
  return (
    <ul role="tree" aria-label={label} className="pb-2">
      {root.children.map((entry) => (
        <Row
          key={entry.path}
          entry={entry}
          depth={0}
          open={open}
          forced={query !== ''}
          selected={selected}
          onToggle={toggle}
          onSelect={onSelect}
          readOnly={readOnly}
        />
      ))}
    </ul>
  );
}

function Row({
  entry,
  depth,
  open,
  forced,
  selected,
  onToggle,
  onSelect,
  readOnly,
}: {
  entry: Entry;
  depth: number;
  open: Set<string>;
  forced: boolean;
  selected: string | null;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
  readOnly: (path: string) => boolean;
}) {
  const pad = { paddingLeft: 10 + depth * 14 };
  const padNote = { paddingLeft: 10 + depth * 14 + 16 };
  if (entry.kind === 'note') {
    return (
      <li role="treeitem" aria-selected={selected === entry.path}>
        <button
          type="button"
          style={padNote}
          title={entry.path}
          onClick={() => onSelect(entry.path)}
          className={`flex w-full items-center gap-1.5 py-[3px] pr-3 text-left text-[13px] hover:bg-hover/70 ${
            selected === entry.path ? 'bg-hover font-medium' : ''
          }`}
        >
          {readOnly(entry.path) ? (
            <Lock className="size-4 shrink-0 p-0.5 text-faint" />
          ) : (
            <FileIcon name={`${entry.name}.md`} className="size-4" />
          )}
          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
        </button>
      </li>
    );
  }
  const isOpen = forced || open.has(entry.path);
  return (
    <li role="treeitem" aria-expanded={isOpen} aria-selected={false}>
      <button
        type="button"
        style={pad}
        onClick={() => onToggle(entry.path)}
        className="flex w-full items-center gap-1 py-[3px] pr-3 text-left text-[13px] hover:bg-hover/70"
      >
        <ChevronRight className={`size-3 shrink-0 text-faint transition-transform ${isOpen ? 'rotate-90' : ''}`} />
        <FolderIcon name={entry.name} open={isOpen} className="size-4" />
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
        <span className="text-xs text-faint tabular-nums">{entry.count}</span>
      </button>
      {isOpen && (
        <ul role="group">
          {entry.children.map((child) => (
            <Row
              key={child.path}
              entry={child}
              depth={depth + 1}
              open={open}
              forced={forced}
              selected={selected}
              onToggle={onToggle}
              onSelect={onSelect}
              readOnly={readOnly}
            />
          ))}
        </ul>
      )}
    </li>
  );
}
