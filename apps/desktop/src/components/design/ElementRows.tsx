import { BracketsAngleIcon, CaretRightIcon, CubeIcon, ImageIcon, TextTIcon } from '@getnothing/icons';
import { memo, useEffect, useRef } from 'react';

import type { TreeRow } from '@/lib/design/protocol';
import type { IconComponent } from '@/lib/icons';

import type { ElementTree } from './useElementTree';

const TEXT = /^(h[1-6]|p|a|span|label|li|strong|em|small|time|button)$/;

function iconOf(row: TreeRow): IconComponent {
  if (row.component) return CubeIcon;
  if (row.tag === 'img' || row.tag === 'picture' || row.tag === 'svg' || row.tag === 'video') return ImageIcon;
  return !row.parent && row.text && TEXT.test(row.tag) ? TextTIcon : BracketsAngleIcon;
}

/** The arrow that opens a row of the layers. */
export function Disclosure({ open, label, onClick }: { open: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-expanded={open}
      draggable={false}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className="-mx-0.5 grid size-4 shrink-0 place-items-center rounded-[4px] text-faint outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent"
    >
      <CaretRightIcon className={`size-3 transition-transform duration-100 ${open ? 'rotate-90' : ''}`} />
    </button>
  );
}

/**
 * The elements of a frame's page under its row in the layers: components by name, the others by their text or tag.
 * Pointing at one outlines it in the page, a click selects it there.
 */
export const ElementRows = memo(function ElementRows({
  frameId,
  tree,
  depth,
  selected,
  onToggle,
  onSelect,
  onHover,
}: {
  frameId: string;
  /** Null until the page told its elements. */
  tree: ElementTree | null;
  /** The frame's own depth. */
  depth: number;
  /** The path of the element selected in this frame. */
  selected: string | null;
  onToggle: (frameId: string, path: string) => void;
  onSelect: (frameId: string, path: string) => void;
  onHover: (frameId: string, path: string | null) => void;
}) {
  const current = useRef<HTMLDivElement>(null);
  const shown = selected !== null && !!tree?.rows.some((r) => r.path === selected);
  useEffect(() => {
    if (shown) current.current?.scrollIntoView({ block: 'nearest' });
  }, [selected, shown]);

  const indent = (level: number) => ({ paddingLeft: 6 + (depth + 1 + level) * 14 });
  const note = (text: string) => (
    <p className="flex h-row-tree items-center text-[12px] text-faint" style={indent(0)}>
      {text}
    </p>
  );
  if (!tree) return note('Waiting for the page…');
  if (tree.rows.length === 0) return note('Nothing on the page.');
  return (
    <div role="group" onPointerLeave={() => onHover(frameId, null)}>
      {tree.rows.map((row, i) => {
        const Icon = iconOf(row);
        const isSelected = row.path === selected;
        const name = row.component ?? row.text ?? row.tag;
        return (
          <div
            // Two elements may share a path (a very deep one): the place tells them apart.
            key={`${i}:${row.path}`}
            ref={isSelected ? current : undefined}
            role="treeitem"
            aria-level={depth + row.depth + 2}
            aria-selected={isSelected}
            aria-expanded={row.parent ? row.open : undefined}
            onPointerEnter={() => onHover(frameId, row.path)}
            onClick={() => onSelect(frameId, row.path)}
            onDoubleClick={() => row.parent && onToggle(frameId, row.path)}
            style={indent(row.depth)}
            className={`flex h-row-tree min-w-0 cursor-default items-center gap-1.5 rounded-[7px] pr-2 ${
              isSelected ? 'bg-accent-soft text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
            }`}
          >
            {row.parent ? (
              <Disclosure
                open={row.open}
                label={`${row.open ? 'Close' : 'Open'} ${name}`}
                onClick={() => onToggle(frameId, row.path)}
              />
            ) : (
              <span aria-hidden className="-mx-0.5 size-4 shrink-0" />
            )}
            <Icon
              className={`size-3.5 shrink-0 ${row.component || isSelected ? 'text-accent-text' : 'text-faint'}`}
              variant="regular"
            />
            <span className="min-w-0 truncate" title={`${name} <${row.tag}>`}>
              {name}
            </span>
            {row.component && row.text && (
              <span className="min-w-0 flex-1 truncate text-[12px] text-faint">{row.text}</span>
            )}
          </div>
        );
      })}
      {tree.cut && note('More elements than shown: close some.')}
    </div>
  );
});
