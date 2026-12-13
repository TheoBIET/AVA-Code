import {
  CircleIcon,
  EyeIcon,
  EyeSlashIcon,
  HashStraightIcon,
  ImageIcon,
  LockIcon,
  LockOpenIcon,
  PlusIcon,
  ShapesIcon,
  SquareIcon,
  TextTIcon,
} from '@getnothing/icons';
import { useState } from 'react';

import { isLocked, moveInto } from '@/lib/design/edits';
import { chainOf, toggled } from '@/lib/design/selection';
import type { Change, Doc, Node, NodeType, Page } from '@/lib/design/types';

import { IconButton } from '../ui';
import { TextField } from './props/Fields';

const ICONS: Record<NodeType, typeof HashStraightIcon> = {
  frame: HashStraightIcon,
  text: TextTIcon,
  rect: SquareIcon,
  ellipse: CircleIcon,
  image: ImageIcon,
  icon: ShapesIcon,
};

/** Where on a row (0 top, 1 bottom) a drop lands: into a frame by its middle, else before or after the row. */
function dropPlace(frame: boolean, fraction: number): Drop['where'] {
  if (frame && fraction > 0.25 && fraction < 0.75) return 'inside';
  return fraction < 0.5 ? 'before' : 'after';
}

type Drop = { id: string; where: 'before' | 'inside' | 'after' };

/**
 * The left panel: the pages (rename, add), the page's screens (click to bring one into view; a dot on a screen an
 * agent is editing) and the layers of the selection's screen as a tree. Layers drag to reorder and reparent, rename on
 * double-click, and have an eye (visible) and a lock.
 */
export function LayersPanel({
  doc,
  page,
  onPage,
  selection,
  onSelect,
  onFocus,
  busy,
  readOnly,
  apply,
}: {
  doc: Doc;
  page: string | null;
  onPage: (id: string) => void;
  selection: string[];
  onSelect: (ids: string[]) => void;
  /** Brings a screen into the canvas's view. */
  onFocus: (id: string) => void;
  /** Screens an agent is editing right now. */
  busy: Set<string>;
  readOnly: boolean;
  apply: (label: string, changes: Change[]) => Promise<boolean>;
}) {
  const current = doc.pages.find((p) => p.id === page) ?? doc.pages[0];
  const screens = (current?.children ?? []).filter((id) => doc.nodes[id]);
  const selected = selection[0] ? chainOf(doc, selection[0])[0] : undefined;
  const root = selected && screens.includes(selected) ? selected : screens[0];
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);

  const setPages = (label: string, pages: Page[]) => void apply(label, [{ op: 'setPages', pages }]);
  const addPage = () => {
    const taken = new Set(doc.pages.map((p) => p.id));
    let n = doc.pages.length + 1;
    while (taken.has(`page-${n}`)) n++;
    setPages('Add a page', [...doc.pages, { id: `page-${n}`, name: `Page ${doc.pages.length + 1}`, children: [] }]);
  };

  /** Drops `dragging` where `drop` says: among a frame's children (before or after a sibling) or into a frame. */
  const finishDrop = (target: Drop) => {
    const id = dragging;
    setDragging(null);
    setDrop(null);
    if (!id || id === target.id || readOnly) return;
    const node = doc.nodes[target.id];
    if (!node) return;
    let parent: string | null;
    let slot: number;
    if (target.where === 'inside') {
      parent = target.id;
      slot = node.children?.length ?? 0;
    } else {
      parent = node.parent ?? null;
      const siblings = parent ? (doc.nodes[parent]?.children ?? []) : [];
      slot = siblings.indexOf(target.id) + (target.where === 'after' ? 1 : 0);
    }
    // A screen has no frame to move into: the layers drop within frames only.
    if (parent === null) return;
    const changes = moveInto(doc, selection.includes(id) ? selection : [id], parent, slot);
    if (changes.length) void apply('Move a layer', changes);
  };

  const row = (id: string, depth: number): React.ReactNode => {
    const node: Node | undefined = doc.nodes[id];
    if (!node) return null;
    const Icon = ICONS[node.type];
    const locked = isLocked(doc, id);
    const isSelected = selection.includes(id);
    const label = node.name || node.text || node.type;
    return (
      <div key={id}>
        <div
          role="treeitem"
          aria-selected={isSelected}
          aria-label={label}
          draggable={!readOnly && !locked && renaming !== id && node.parent !== null && node.parent !== undefined}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            setDragging(id);
          }}
          onDragEnd={() => {
            setDragging(null);
            setDrop(null);
          }}
          onDragOver={(e) => {
            if (!dragging || dragging === id) return;
            e.preventDefault();
            const box = e.currentTarget.getBoundingClientRect();
            const fraction = (e.clientY - box.top) / box.height;
            const where = dropPlace(node.type === 'frame', fraction);
            setDrop((prev) => (prev?.id === id && prev.where === where ? prev : { id, where }));
          }}
          onDrop={(e) => {
            e.preventDefault();
            if (drop) finishDrop(drop);
          }}
          onClick={(e) => onSelect(e.shiftKey || e.metaKey ? toggled(selection, id) : [id])}
          onDoubleClick={() => !readOnly && !locked && setRenaming(id)}
          style={{ paddingLeft: 8 + depth * 12 }}
          className={`group/layer relative flex h-7 items-center gap-1.5 pr-1 text-[13px] select-none ${
            isSelected ? 'bg-selected text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
          } ${node.visible === false ? 'opacity-50' : ''} ${dragging === id ? 'opacity-40' : ''} ${
            drop?.id === id && drop.where === 'inside' ? 'bg-accent/15' : ''
          }`}
        >
          {drop?.id === id && drop.where !== 'inside' && (
            <span
              aria-hidden="true"
              className={`absolute right-1 left-2 h-0.5 rounded bg-accent ${drop.where === 'before' ? 'top-0' : 'bottom-0'}`}
            />
          )}
          <Icon className="size-3.5 shrink-0" />
          {renaming === id ? (
            <div
              className="min-w-0 flex-1"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)}
            >
              <TextField
                label="Layer name"
                autoFocus
                onDone={() => setRenaming(null)}
                value={node.name ?? ''}
                placeholder={node.type}
                onCommit={(name) =>
                  void apply('Rename a layer', [{ op: 'set', id, attr: 'name', value: name.trim() || null }])
                }
              />
            </div>
          ) : (
            <span className="min-w-0 flex-1 truncate">{label}</span>
          )}
          <span className="flex shrink-0 items-center opacity-0 group-hover/layer:opacity-100 focus-within:opacity-100 [&:has([aria-pressed=true])]:opacity-100">
            <IconButton
              label={node.locked ? 'Unlock' : 'Lock'}
              size="sm"
              aria-pressed={node.locked === true}
              disabled={readOnly}
              onClick={(e) => {
                e.stopPropagation();
                void apply(node.locked ? 'Unlock a layer' : 'Lock a layer', [
                  { op: 'set', id, attr: 'locked', value: node.locked ? null : true },
                ]);
              }}
            >
              {node.locked ? <LockIcon /> : <LockOpenIcon />}
            </IconButton>
            <IconButton
              label={node.visible === false ? 'Show' : 'Hide'}
              size="sm"
              aria-pressed={node.visible === false}
              disabled={readOnly}
              onClick={(e) => {
                e.stopPropagation();
                void apply(node.visible === false ? 'Show a layer' : 'Hide a layer', [
                  { op: 'set', id, attr: 'visible', value: node.visible === false ? null : false },
                ]);
              }}
            >
              {node.visible === false ? <EyeSlashIcon /> : <EyeIcon />}
            </IconButton>
          </span>
        </div>
        {(node.children ?? []).map((child) => row(child, depth + 1))}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <section className="border-b border-border px-1 py-2">
        <div className="flex h-6 items-center justify-between px-2">
          <h3 className="text-xs font-medium text-muted">Pages</h3>
          <IconButton label="Add a page" size="sm" disabled={readOnly} onClick={addPage}>
            <PlusIcon />
          </IconButton>
        </div>
        {doc.pages.map((p) => (
          <div
            key={p.id}
            role="button"
            tabIndex={0}
            aria-pressed={p.id === current?.id}
            onClick={() => onPage(p.id)}
            onKeyDown={(e) => e.key === 'Enter' && onPage(p.id)}
            onDoubleClick={() => !readOnly && setRenaming(`page:${p.id}`)}
            className={`flex h-7 items-center px-2 text-[13px] select-none ${
              p.id === current?.id ? 'bg-selected text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
            }`}
          >
            {renaming === `page:${p.id}` ? (
              <div className="w-full" onClick={(e) => e.stopPropagation()}>
                <TextField
                  label="Page name"
                  autoFocus
                  onDone={() => setRenaming(null)}
                  value={p.name}
                  onCommit={(name) =>
                    name.trim() &&
                    setPages(
                      'Rename a page',
                      doc.pages.map((q) => (q.id === p.id ? { ...q, name: name.trim() } : q)),
                    )
                  }
                />
              </div>
            ) : (
              <span className="truncate">{p.name}</span>
            )}
          </div>
        ))}
      </section>
      <section className="border-b border-border px-1 py-2">
        <h3 className="flex h-6 items-center px-2 text-xs font-medium text-muted">Screens</h3>
        {screens.length === 0 && <p className="px-2 py-1 text-xs text-faint">No screens on this page.</p>}
        {screens.map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              onSelect([id]);
              onFocus(id);
            }}
            className={`flex h-7 w-full items-center gap-2 px-2 text-left text-[13px] ${
              id === root ? 'text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
            }`}
          >
            <span className="min-w-0 flex-1 truncate">{doc.nodes[id]?.name || 'Screen'}</span>
            {busy.has(id) && (
              <span title="An agent is editing" className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" />
            )}
          </button>
        ))}
      </section>
      <section role="tree" aria-label="Layers" className="py-2">
        <h3 className="flex h-6 items-center px-3 text-xs font-medium text-muted">Layers</h3>
        {root ? row(root, 0) : <p className="px-3 py-1 text-xs text-faint">Nothing to show.</p>}
      </section>
    </div>
  );
}
