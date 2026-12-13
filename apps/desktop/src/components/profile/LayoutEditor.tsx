import { ArrowUUpLeftIcon, CheckIcon, PlusIcon } from '@getnothing/icons';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { keyLabel } from '@/lib/platform';

import { Button, IconButton } from '../ui';

/** The sheet over a grid in edit mode: the widget gallery, the page's settings or one block's. */
export type EditSheet = 'gallery' | 'page' | { block: string } | null;

/**
 * Edit mode for a grid of blocks, the same on the user's page and on Home: every change shows at once; while
 * arranging, saves wait for a pause (a drag or a resize is one write) and the state before each change is kept for
 * Undo (⌘Z); ⌘E turns edit mode on and off, Delete removes the selected block. `persist` saves a document; it gets
 * `load` to put back what is saved when the save fails.
 */
export function useLayoutEditor<T>(persist: (doc: T, load: (doc: T) => void) => void, initial: T | null = null) {
  const [doc, setDoc] = useState<T | null>(initial);
  // The document as last changed, for changes that land after an await.
  const latest = useRef<T | null>(initial);
  const history = useRef<T[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [sheet, setSheet] = useState<EditSheet>(null);
  // The widget just removed, offered back for a few seconds.
  const [removed, setRemoved] = useState<{ label: string; key: number } | null>(null);
  // Set by the view on each render: removes the selected block, for Delete and Backspace.
  const removeSelected = useRef<(() => void) | null>(null);
  const save = useRef(persist);
  save.current = persist;

  const load = useCallback((next: T) => {
    latest.current = next;
    setDoc(next);
  }, []);
  const write = useCallback((next: T) => save.current(next, load), [load]);

  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback(() => {
    if (!pending.current) return;
    clearTimeout(pending.current);
    pending.current = null;
    if (latest.current) write(latest.current);
  }, [write]);
  const schedule = useCallback(() => {
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      pending.current = null;
      if (latest.current) write(latest.current);
    }, 600);
  }, [write]);
  // Leaving the view saves at once.
  useEffect(() => flush, [flush]);

  const change = useCallback(
    (update: (doc: T) => T) => {
      const before = latest.current;
      if (before === null) return;
      const next = update(before);
      if (next === before) return;
      latest.current = next;
      setDoc(next);
      if (editingRef.current) {
        history.current = [...history.current.slice(-49), before];
        setCanUndo(true);
        schedule();
      } else write(next);
    },
    [schedule, write],
  );

  const undo = useCallback(() => {
    const before = history.current.pop();
    setCanUndo(history.current.length > 0);
    setRemoved(null);
    if (!before) return;
    load(before);
    schedule();
  }, [load, schedule]);

  const startEditing = useCallback(() => {
    if (editingRef.current) return;
    history.current = [];
    setCanUndo(false);
    editingRef.current = true;
    setEditing(true);
  }, []);
  const finish = useCallback(() => {
    if (!editingRef.current) return;
    editingRef.current = false;
    setEditing(false);
    setSelected(null);
    setSheet(null);
    setRemoved(null);
    history.current = [];
    setCanUndo(false);
    flush();
  }, [flush]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest('input, [contenteditable="true"]');
      if ((e.key === 'Backspace' || e.key === 'Delete') && !typing && editingRef.current && removeSelected.current) {
        e.preventDefault();
        removeSelected.current();
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'e' && !e.shiftKey) {
        e.preventDefault();
        if (editingRef.current) finish();
        else startEditing();
      } else if (k === 'z' && !e.shiftKey && editingRef.current) {
        if (typing) return;
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [finish, startEditing, undo]);

  // The removal notice goes after a while; Undo stays in the toolbar.
  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(() => setRemoved(null), 5000);
    return () => clearTimeout(timer);
  }, [removed]);

  return {
    doc,
    latest,
    load,
    change,
    undo,
    canUndo,
    editing,
    startEditing,
    finish,
    selected,
    setSelected,
    sheet,
    setSheet,
    removed,
    setRemoved,
    removeSelected,
  };
}

/** Edit mode's floating toolbar at the foot of the grid, and the notice that offers a removed widget back. */
export function EditBar({
  label,
  removed,
  canUndo,
  onUndo,
  onAdd,
  onDone,
  children,
}: {
  label: string;
  removed: { label: string; key: number } | null;
  canUndo: boolean;
  onUndo: () => void;
  onAdd: () => void;
  onDone: () => void;
  /** The view's own buttons, after "Add widget". */
  children?: ReactNode;
}) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-5 z-30 flex flex-col items-center gap-2">
      {removed && (
        <div
          key={removed.key}
          role="status"
          className="pointer-events-auto flex animate-sheet items-center gap-3 rounded-xl border border-border-strong bg-panel py-1.5 pr-1.5 pl-3.5 text-[13px] shadow-[0_8px_28px_rgb(0_0_0/0.18)]"
        >
          <span>
            Removed <b className="font-medium">{removed.label}</b>
          </span>
          <Button variant="ghost" onClick={onUndo}>
            <ArrowUUpLeftIcon /> Undo
          </Button>
        </div>
      )}
      <div
        role="toolbar"
        aria-label={label}
        className="pointer-events-auto flex animate-sheet items-center gap-1 rounded-2xl border border-border-strong bg-panel p-1.5 shadow-[0_12px_40px_rgb(0_0_0/0.22)]"
      >
        <Button onClick={onAdd}>
          <PlusIcon /> Add widget
        </Button>
        {children}
        <span className="mx-1 h-4 w-px bg-border" />
        <IconButton label={keyLabel('Undo (⌘Z)')} onClick={onUndo} disabled={!canUndo}>
          <ArrowUUpLeftIcon className="size-4" />
        </IconButton>
        <Button variant="primary" onClick={onDone} title={keyLabel('Done arranging (⌘E)')}>
          <CheckIcon /> Done
        </Button>
      </div>
    </div>
  );
}
