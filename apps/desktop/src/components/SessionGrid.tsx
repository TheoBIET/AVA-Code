import { Plus } from 'lucide-react';
import type { ReactNode } from 'react';

import { type MenuItem, useOverlay } from './Overlay';
import { IconButton } from './ui';

/**
 * Sessions as the sidebar shows them: a titled grid of tiles, each a mark (a creature, a folder, Hermes) over its
 * name, then a New tile. Folded into the code session's rail (`compact`), the marks alone, their names in the tooltip.
 * The project's sessions and Hermes's conversations both use it.
 */
export function SessionGrid({
  title,
  label,
  compact = false,
  loading = false,
  onNew,
  newLabel,
  children,
  after = null,
}: {
  title: string;
  /** The list's accessible name. */
  label: string;
  compact?: boolean;
  /** Two skeleton tiles while the list is read. */
  loading?: boolean;
  onNew: () => void;
  /** The header's + button's label. */
  newLabel: string;
  children: ReactNode;
  /** Under the grid: a note, a button. */
  after?: ReactNode;
}) {
  return (
    <section aria-label={title} className={compact ? 'flex flex-col items-center' : 'flex flex-col'}>
      {!compact && (
        <header className="flex items-center justify-between px-2 pt-3.5 pb-1.5 text-[11px] font-medium text-faint">
          <span>{title}</span>
          <IconButton label={newLabel} size="sm" onClick={onNew}>
            <Plus className="size-3.5!" />
          </IconButton>
        </header>
      )}
      <div
        role="listbox"
        aria-label={label}
        className={compact ? 'flex flex-col items-center gap-1' : 'grid grid-cols-3 gap-0.5 px-0.5'}
      >
        {children}
        {loading &&
          [0, 1].map((i) => (
            <div key={i} className="flex flex-col items-center gap-1.5 py-2" aria-hidden>
              <div className="skeleton size-[30px] rounded-[10px]" />
              {!compact && <div className="skeleton h-2 w-12 rounded" />}
            </div>
          ))}
        {!compact && (
          <button
            type="button"
            onClick={onNew}
            className="flex press flex-col items-center gap-1 rounded-[10px] px-0.5 pt-2 pb-1.5 text-[11px] leading-[15px] text-faint hover:bg-hover hover:text-foreground"
          >
            <span className="grid size-[30px] place-items-center rounded-[10px] shadow-[inset_0_0_0_1px_var(--color-border-strong)]">
              <Plus className="size-3.5" />
            </span>
            <span className="min-h-[30px]">New</span>
          </button>
        )}
      </div>
      {!compact && after}
    </section>
  );
}

/** One tile of a `SessionGrid`: its mark over its name; selected, a lifted chip. */
export function SessionTile({
  compact = false,
  selected,
  onSelect,
  mark,
  name,
  title,
  menu,
}: {
  compact?: boolean;
  selected: boolean;
  onSelect: () => void;
  mark: ReactNode;
  name: string;
  /** The tooltip: what the tile is, in a line. */
  title: string;
  /** Its menu: on a right click, the context-menu key or Shift+F10. */
  menu: () => MenuItem[];
}) {
  const { openMenu, menuKey } = useOverlay();
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      aria-label={name}
      title={compact ? title : undefined}
      onClick={onSelect}
      onContextMenu={(e) => openMenu(e, menu())}
      onKeyDown={(e) => menuKey(e, menu)}
      className={`flex press flex-col items-center rounded-[10px] text-[11px] leading-[15px] ${
        compact ? 'p-1' : 'gap-1 px-0.5 pt-2 pb-1.5'
      } ${
        selected
          ? 'bg-selected text-foreground shadow-[0_1px_2px_var(--ava-sel-drop),inset_0_0.5px_0_var(--ava-sel-rim)]'
          : 'text-muted hover:bg-hover hover:text-foreground'
      }`}
    >
      {mark}
      {!compact && (
        <span title={title} className="line-clamp-2 min-h-[30px] max-w-full text-center break-words">
          {name}
        </span>
      )}
    </button>
  );
}
