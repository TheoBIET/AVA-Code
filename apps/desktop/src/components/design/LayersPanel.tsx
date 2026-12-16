import {
  BoundingBoxIcon,
  EyeIcon,
  EyeSlashIcon,
  FileIcon,
  HashStraightIcon,
  ImageIcon,
  ImagesIcon,
  LockSimpleIcon,
  LockSimpleOpenIcon,
  PlusIcon,
  TrashIcon,
} from '@getnothing/icons';
import { type DragEvent, Fragment, memo, type MouseEvent, useMemo, useState } from 'react';

import { type LayerRow, layerRows } from '@/lib/design/layers';
import { isHidden, isLocked, itemOf } from '@/lib/design/selection';
import type { Page } from '@/lib/design/types';
import type { IconComponent } from '@/lib/icons';

import { useTooltip } from '../Floating';
import { Disclosure, ElementRows } from './ElementRows';
import { RenameField } from './RenameField';
import type { ElementTree } from './useElementTree';

/** The drag of a layer row, by its id. */
const ROW_DRAG = 'application/x-ava-layer';

const KIND_ICON: Record<LayerRow['kind'], IconComponent> = {
  section: BoundingBoxIcon,
  frame: HashStraightIcon,
  image: ImageIcon,
};

/** Where a dragged row would land: before a row (a line above it), into a section (on top of it), or at the end. */
type DropAt = { before: string } | { after: string } | { into: string } | { end: true };

const ICON_BUTTON =
  'grid size-5 shrink-0 place-items-center rounded-[5px] text-faint transition-colors duration-100 hover:bg-hover hover:text-foreground outline-none focus-visible:outline-2 focus-visible:outline-accent';

export type LayersPanelProps = {
  pages: Page[];
  page: Page;
  onPage: (id: string) => void;
  onAddPage: () => void;
  onRemovePage: (id: string) => void;
  onRenamePage: (id: string, value: string | null) => void;
  selected: string[];
  /** A row clicked: `toggle` with ⇧ or ⌘. */
  onSelect: (id: string, toggle: boolean) => void;
  /** The row being renamed here, if any. */
  renaming: string | null;
  onRenameStart: (id: string) => void;
  onRenameDone: (id: string, value: string | null) => void;
  onToggle: (id: string, flag: 'hidden' | 'locked') => void;
  /** A row dropped before another (null: at the end of the list; a section's id: on top of it). */
  /** A row dropped before a row (null: at the end of the list), on a section's row, or after the last row of a list. */
  onReorder: (id: string, to: { before: string | null } | { after: string }) => void;
  onMenu: (e: MouseEvent, id: string) => void;
  /** The frames whose page's elements are shown, by id (null until the page told them). */
  trees: Record<string, ElementTree | null>;
  /** The element selected in a frame's page. */
  element: { frameId: string; path: string } | null;
  onTree: (frameId: string) => void;
  onElementToggle: (frameId: string, path: string) => void;
  onElementSelect: (frameId: string, path: string) => void;
  /** The element pointed at; null: none. */
  onElementHover: (frameId: string, path: string | null) => void;
  /** The before/after proofs of this page's frames, newest first. */
  proofs: { id: string; label: string; done: boolean }[];
  onOpenProof: (id: string) => void;
};

/**
 * The Design view's left panel, a plate beside the canvas: the canvas's pages (add, rename with a double-click, remove
 * all but the last) and the page's layers: sections with their frames and images, twins under their main, top-most
 * first. A click selects (⇧ or ⌘ adds), a double-click renames, rows drag to restack or to move a frame into or out of
 * a section, and each row has an eye and a lock (shown on hover, and always when on). A frame's arrow shows the
 * elements of its page (`ElementRows`). Under them, the page's
 * before/after proofs, each opening side by side. Its keys are the canvas's.
 */
function LayersPanelView(props: LayersPanelProps) {
  const { pages, page, selected, renaming, onReorder } = props;
  const rows = useMemo(() => layerRows(page), [page]);
  const [drag, setDrag] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropAt | null>(null);
  const [renamingPage, setRenamingPage] = useState<string | null>(null);
  const { tipProps, node } = useTooltip({ side: 'bottom', delay: 350 });

  /**
   * Where a drag over `row` lands: the upper half before it; the lower half before the next row of its list, or after
   * it when it is the last one there.
   */
  const dropAt = (e: DragEvent<HTMLElement>, index: number): DropAt | null => {
    const row = rows[index];
    if (!row || drag === null) return null;
    if (row.kind === 'section') return { into: row.id };
    const box = e.currentTarget.getBoundingClientRect();
    const main = row.twinOf ?? row.id;
    if (e.clientY < box.top + box.height / 2) return { before: main };
    // The next row that is not one of this group's twins, when it sits in the same list.
    const depth = rows[rows.findIndex((r) => r.id === main)]?.depth ?? row.depth;
    const next = rows.slice(index + 1).find((r) => r.twinOf !== main);
    if (next && next.kind !== 'section' && next.twinOf === null && next.depth === depth) return { before: next.id };
    return { after: main };
  };

  const dropOn = (at: DropAt) => {
    if (drag === null) return;
    if ('end' in at) onReorder(drag, { before: null });
    else if ('into' in at) onReorder(drag, { before: at.into });
    else onReorder(drag, at);
  };

  const endDrag = () => {
    setDrag(null);
    setDrop(null);
  };

  const dimmed = (row: LayerRow) => {
    const found = itemOf(page, row.id);
    return found ? isHidden(page, found.item) : false;
  };
  // Its own lock or its section's: it stays where it is, as on the canvas.
  const locked = (row: LayerRow) => {
    const found = itemOf(page, row.id);
    return found ? isLocked(page, found.item) : row.locked;
  };

  return (
    <aside
      aria-label="Pages and layers"
      data-command-scope="design"
      className="flex w-60 shrink-0 flex-col overflow-hidden rounded-plate bg-panel text-[13px] shadow-[inset_0_0_0_1px_var(--color-border)] max-xl:w-52"
    >
      <div className="flex h-9 shrink-0 items-center justify-between pr-1.5 pl-3">
        <h2 className="text-[11px] font-medium text-faint">Pages</h2>
        <button
          type="button"
          aria-label="Add a page"
          className={ICON_BUTTON}
          onClick={props.onAddPage}
          {...tipProps('Add a page')}
        >
          <PlusIcon className="size-3.5" />
        </button>
      </div>
      <div role="listbox" aria-label="Pages" className="max-h-[30%] shrink-0 overflow-auto px-1.5 pb-1.5">
        {pages.map((p) => {
          const current = p.id === page.id;
          return (
            <div
              key={p.id}
              role="option"
              aria-selected={current}
              tabIndex={-1}
              onClick={() => props.onPage(p.id)}
              onDoubleClick={() => setRenamingPage(p.id)}
              className={`group flex h-row-tree cursor-default items-center gap-1.5 rounded-[7px] pr-1 pl-2 ${
                current ? 'bg-accent-soft text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
              }`}
            >
              <FileIcon className="size-3.5 shrink-0 text-faint" variant="regular" />
              {renamingPage === p.id ? (
                <RenameField
                  label="Page name"
                  initial={p.name}
                  className="h-5 flex-1 text-[13px]"
                  onDone={(value) => {
                    setRenamingPage(null);
                    props.onRenamePage(p.id, value);
                  }}
                />
              ) : (
                <span className={`min-w-0 flex-1 truncate ${current ? 'font-medium' : ''}`} title={p.name}>
                  {p.name}
                </span>
              )}
              {pages.length > 1 && renamingPage !== p.id && (
                <button
                  type="button"
                  aria-label={`Remove ${p.name}`}
                  className={`${ICON_BUTTON} opacity-0 group-hover:opacity-100 focus-visible:opacity-100`}
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onRemovePage(p.id);
                  }}
                >
                  <TrashIcon className="size-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div aria-hidden className="mx-3 h-px shrink-0 bg-border" />
      <div className="flex h-9 shrink-0 items-center pl-3">
        <h2 className="text-[11px] font-medium text-faint">Layers</h2>
      </div>
      <div
        role="tree"
        aria-label="Layers"
        aria-multiselectable
        tabIndex={0}
        className="min-h-0 flex-1 overflow-auto px-1.5 pb-2 outline-none"
        onDragOver={(e) => {
          if (drag === null || !e.dataTransfer.types.includes(ROW_DRAG)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          // Below the rows: the end of the list.
          if (e.target === e.currentTarget) setDrop({ end: true });
        }}
        onDrop={(e) => {
          if (drag === null || !e.dataTransfer.types.includes(ROW_DRAG)) return;
          e.preventDefault();
          if (e.target === e.currentTarget) dropOn({ end: true });
          endDrag();
        }}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDrop(null);
        }}
      >
        {rows.length === 0 && <p className="px-2 py-1.5 text-[12px] text-faint">Nothing on this page yet.</p>}
        {rows.map((row, index) => {
          const Icon = KIND_ICON[row.kind];
          const isSelected = selected.includes(row.id);
          const draggable = row.kind !== 'section' && row.twinOf === null && !locked(row) && renaming !== row.id;
          const lineHere = drop !== null && 'before' in drop && drop.before === row.id;
          // After a group: under its last row (the main or its last twin).
          const lineBelow =
            drop !== null &&
            'after' in drop &&
            (row.id === drop.after || row.twinOf === drop.after) &&
            rows[index + 1]?.twinOf !== drop.after;
          const into = drop !== null && 'into' in drop && drop.into === row.id;
          let tone = 'text-muted group-hover:text-foreground';
          if (dimmed(row)) tone = 'text-faint';
          else if (isSelected) tone = 'text-foreground';
          const tree = row.kind === 'frame' ? props.trees[row.id] : undefined;
          return (
            <Fragment key={row.id}>
              <div
                role="treeitem"
                aria-expanded={row.kind === 'frame' ? tree !== undefined : undefined}
                aria-level={row.depth + 1}
                aria-selected={isSelected}
                data-layer-id={row.id}
                draggable={draggable}
                onClick={(e) => props.onSelect(row.id, e.shiftKey || e.metaKey || e.ctrlKey)}
                onDoubleClick={() => props.onRenameStart(row.id)}
                onContextMenu={(e) => props.onMenu(e, row.id)}
                onDragStart={(e) => {
                  e.dataTransfer.setData(ROW_DRAG, row.id);
                  e.dataTransfer.effectAllowed = 'move';
                  setDrag(row.id);
                }}
                onDragEnd={endDrag}
                onDragOver={(e) => {
                  if (drag === null || !e.dataTransfer.types.includes(ROW_DRAG)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'move';
                  setDrop(dropAt(e, index));
                }}
                onDrop={(e) => {
                  if (drag === null || !e.dataTransfer.types.includes(ROW_DRAG)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const at = dropAt(e, index);
                  if (at) dropOn(at);
                  endDrag();
                }}
                style={{ paddingLeft: 6 + row.depth * 14 }}
                className={`group relative flex h-row-tree cursor-default items-center gap-1.5 rounded-[7px] pr-1 ${
                  isSelected ? 'bg-accent-soft' : 'hover:bg-hover'
                } ${into ? 'shadow-[inset_0_0_0_1.5px_var(--color-accent)]' : ''} ${drag === row.id ? 'opacity-50' : ''}`}
              >
                {lineHere && (
                  <span
                    aria-hidden
                    className="pointer-events-none absolute -top-px right-1 h-0.5 rounded-full bg-accent"
                    style={{ left: 6 + row.depth * 14 }}
                  />
                )}
                {lineBelow && (
                  <span
                    aria-hidden
                    className="pointer-events-none absolute right-1 -bottom-px h-0.5 rounded-full bg-accent"
                    style={{ left: 6 + (row.twinOf === null ? row.depth : row.depth - 1) * 14 }}
                  />
                )}
                {row.kind === 'frame' && (
                  <Disclosure
                    open={tree !== undefined}
                    label={`${tree === undefined ? 'Show' : 'Hide'} the elements of ${row.name}`}
                    onClick={() => props.onTree(row.id)}
                  />
                )}
                {row.kind === 'image' && <span aria-hidden className="-mx-0.5 size-4 shrink-0" />}
                <Icon
                  className={`size-3.5 shrink-0 ${isSelected ? 'text-accent-text' : 'text-faint'}`}
                  variant={row.kind === 'section' ? 'bold' : 'regular'}
                />
                {renaming === row.id ? (
                  <RenameField
                    label="Layer name"
                    initial={row.name}
                    className="h-5 flex-1 text-[13px]"
                    onDone={(value) => props.onRenameDone(row.id, value)}
                  />
                ) : (
                  <span
                    className={`min-w-0 flex-1 truncate ${row.kind === 'section' ? 'font-medium' : ''} ${tone}`}
                    title={row.name}
                  >
                    {row.name}
                  </span>
                )}
                <FlagButton
                  on={row.locked}
                  label={row.locked ? `Unlock ${row.name}` : `Lock ${row.name}`}
                  icon={row.locked ? LockSimpleIcon : LockSimpleOpenIcon}
                  onClick={() => props.onToggle(row.id, 'locked')}
                />
                <FlagButton
                  on={row.hidden}
                  label={row.hidden ? `Show ${row.name}` : `Hide ${row.name}`}
                  icon={row.hidden ? EyeSlashIcon : EyeIcon}
                  onClick={() => props.onToggle(row.id, 'hidden')}
                />
              </div>
              {tree !== undefined && (
                <ElementRows
                  frameId={row.id}
                  tree={tree}
                  depth={row.depth}
                  selected={props.element?.frameId === row.id ? props.element.path : null}
                  onToggle={props.onElementToggle}
                  onSelect={props.onElementSelect}
                  onHover={props.onElementHover}
                />
              )}
            </Fragment>
          );
        })}
        {drop !== null && 'end' in drop && <div aria-hidden className="mx-1 mt-px h-0.5 rounded-full bg-accent" />}
      </div>
      {props.proofs.length > 0 && (
        <>
          <div aria-hidden className="mx-3 h-px shrink-0 bg-border" />
          <div className="flex h-9 shrink-0 items-center pl-3">
            <h2 className="text-[11px] font-medium text-faint">Proofs</h2>
          </div>
          <ul aria-label="Proofs" className="max-h-[30%] shrink-0 overflow-auto px-1.5 pb-2">
            {props.proofs.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => props.onOpenProof(p.id)}
                  className="flex h-row-tree w-full cursor-default items-center gap-1.5 rounded-[7px] px-2 text-left text-muted outline-none hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <ImagesIcon className="size-3.5 shrink-0 text-faint" variant="regular" />
                  <span className="min-w-0 flex-1 truncate" title={p.label}>
                    {p.label}
                  </span>
                  <span className={`shrink-0 text-[11px] ${p.done ? 'text-success' : 'text-faint'}`}>
                    {p.done ? 'Before · after' : 'Before'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {node}
    </aside>
  );
}

/** Memoised: the canvas re-renders on every frame of a pan or zoom, this only when its props change. */
export const LayersPanel = memo(LayersPanelView);

/** A row's eye or lock: shown on hover, and always while it is on. */
function FlagButton({
  on,
  label,
  icon: Icon,
  onClick,
}: {
  on: boolean;
  label: string;
  icon: IconComponent;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={label}
      draggable={false}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className={`${ICON_BUTTON} ${on ? 'text-muted' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'}`}
    >
      <Icon className="size-3.5" variant="regular" />
    </button>
  );
}
