import { ArrowElbowDownRightIcon, ListBulletsIcon, PlusIcon, SquaresFourIcon } from '@getnothing/icons';
import { type ReactNode, createContext, useContext, useState } from 'react';

import { type MenuItem, useOverlay } from './Overlay';
import { MARK, useSidebarFolded } from './SidebarSlot';
import { IconButton } from './ui';

/** A tile of the grid, a row of the list, or a mark alone in the folded sidebar's rail. */
export type SessionLook = 'grid' | 'list' | 'rail';
type Layout = Exclude<SessionLook, 'rail'>;

/** The mark's size in each look: the sidebar's one size, so sessions line up with the projects and the rings. */
const MARK_SIZE: Record<SessionLook, number> = { grid: MARK.sm, list: MARK.sm, rail: MARK.md };
const LISTBOX: Record<SessionLook, string> = {
  grid: 'grid grid-cols-3 gap-0.5 px-0.5',
  list: 'flex flex-col gap-px px-0.5',
  rail: 'flex flex-col items-center gap-0.5',
};

const Look = createContext<SessionLook>('grid');
/** How the `SessionGrid` around draws its items. */
export const useSessionLook = () => useContext(Look);

/** The layout as last chosen; until one is, a list once there are more than a grid shows well. */
function useLayout(key: string, count: number): [Layout, (layout: Layout) => void] {
  const [saved, setSaved] = useState(() => localStorage.getItem(key));
  let layout: Layout = count > 5 ? 'list' : 'grid';
  if (saved === 'grid' || saved === 'list') layout = saved;
  return [
    layout,
    (next) => {
      localStorage.setItem(key, next);
      setSaved(next);
    },
  ];
}

/**
 * Sessions as the sidebar shows them: a titled grid of tiles (a mark over its name, then a New tile) or a list of rows
 * (mark, name, a detail, a state in a word), chosen in the header and remembered. Folded into the sidebar's rail, the
 * marks alone, their names in the tooltip. The project's sessions and Home's chat conversations both use it.
 */
export function SessionGrid({
  title,
  label,
  layoutKey,
  count,
  loading = false,
  onNew,
  newLabel,
  children,
  after = null,
}: {
  title: string;
  /** The list's accessible name. */
  label: string;
  /** Where the chosen layout is remembered. */
  layoutKey: string;
  /** How many items there are, for the layout until one is chosen. */
  count: number;
  /** Two skeletons while the list is read. */
  loading?: boolean;
  onNew: () => void;
  /** The header's + button's label. */
  newLabel: string;
  children: ReactNode;
  /** Under the grid: a note, a button. */
  after?: ReactNode;
}) {
  const compact = useSidebarFolded();
  const [layout, setLayout] = useLayout(layoutKey, count);
  const look: SessionLook = compact ? 'rail' : layout;
  return (
    <section aria-label={title} className={compact ? 'flex flex-col items-center' : 'flex flex-col'}>
      {!compact && (
        <header className="flex items-center gap-1 pt-3.5 pr-0.5 pb-1.5 pl-2 text-[11px] font-medium text-faint">
          <span className="flex-1">{title}</span>
          <div role="group" aria-label={`Show the ${title.toLowerCase()} as`} className="flex items-center">
            {(
              [
                ['grid', SquaresFourIcon, 'A grid'],
                ['list', ListBulletsIcon, 'A list'],
              ] as const
            ).map(([id, Icon, name]) => (
              <IconButton
                key={id}
                label={name}
                size="sm"
                aria-pressed={layout === id}
                onClick={() => setLayout(id)}
                className={layout === id ? 'text-foreground' : 'text-faint'}
              >
                <Icon className="size-3.5!" />
              </IconButton>
            ))}
          </div>
          <IconButton label={newLabel} size="sm" onClick={onNew}>
            <PlusIcon className="size-3.5!" />
          </IconButton>
        </header>
      )}
      <div role="listbox" aria-label={label} className={LISTBOX[look]}>
        <Look value={look}>{children}</Look>
        {loading &&
          [0, 1].map((i) =>
            look === 'list' ? (
              <div key={i} className="flex h-9 items-center gap-2.5 px-1.5" aria-hidden>
                <div className="skeleton size-mark-sm rounded-[7px]" />
                <div className="skeleton h-2 w-24 rounded" />
              </div>
            ) : (
              <div key={i} className="flex flex-col items-center gap-1.5 py-2" aria-hidden>
                <div className={`skeleton rounded-[8px] ${compact ? 'size-mark-md' : 'size-mark-sm'}`} />
                {!compact && <div className="skeleton h-2 w-12 rounded" />}
              </div>
            ),
          )}
        {look === 'grid' && (
          <button
            type="button"
            onClick={onNew}
            className="flex press flex-col items-center gap-1 rounded-[10px] px-0.5 pt-2 pb-1.5 text-[11px] leading-[15px] text-faint hover:bg-hover hover:text-foreground"
          >
            <span className="grid size-mark-sm place-items-center squircle shadow-[inset_0_0_0_1px_var(--color-border-strong)]">
              <PlusIcon className="size-3.5" />
            </span>
            <span className="min-h-[30px]">New</span>
          </button>
        )}
      </div>
      {!compact && after}
    </section>
  );
}

/**
 * One item of a `SessionGrid`: in the grid its mark over its name; in the list a row with a detail under the name
 * and its state in a word; selected, a lifted chip.
 */
export function SessionTile({
  selected,
  onSelect,
  mark,
  name,
  detail = null,
  tag = null,
  said = null,
  extra = null,
  title,
  menu,
  depth = 0,
  below = null,
}: {
  /** How deep it nests: a delegation's child sits under its lead (1, or 2 for a child's child). */
  depth?: number;
  /** Lines under the list row, inside the tile (a multi-repo session's repositories); the grid leaves them out. */
  below?: ReactNode;
  selected: boolean;
  onSelect: () => void;
  /** Its mark (an agent's mark, a folder), drawn at the look's size. */
  mark: (size: number) => ReactNode;
  name: string;
  /** The list row's second line: a branch, a date. */
  detail?: ReactNode;
  /** A small icon before its name in the grid (a session's repository); the list says it in `detail`. */
  tag?: ReactNode;
  /** The list row's state in a word, and the colour it says it in. */
  said?: { word: string; tone: string } | null;
  /** A small count before the state in the list row (its subagents). */
  extra?: ReactNode;
  /** The tooltip: what the item is, in a line. */
  title: string;
  /** Its menu: on a right click, the context-menu key or Shift+F10. */
  menu: () => MenuItem[];
}) {
  const { openMenu, menuKey } = useOverlay();
  const look = useSessionLook();
  const chip = selected
    ? 'bg-selected text-foreground shadow-[0_1px_2px_var(--ava-sel-drop),inset_0_0.5px_0_var(--ava-sel-rim)]'
    : 'text-muted hover:bg-hover hover:text-foreground';
  const shared = {
    type: 'button' as const,
    role: 'option',
    'aria-selected': selected,
    'aria-label': name,
    onClick: onSelect,
    onContextMenu: (e: React.MouseEvent) => openMenu(e, menu()),
    onKeyDown: (e: React.KeyboardEvent) => menuKey(e, menu),
  };
  if (look === 'list') {
    const row = (
      <button
        {...shared}
        title={title}
        style={depth > 0 ? { marginLeft: depth * 14 } : undefined}
        className={`relative flex h-9 press items-center gap-2.5 rounded-control px-1.5 text-left ${chip}`}
      >
        {depth > 0 && (
          <span
            aria-hidden
            className="absolute top-0 -left-[7px] h-[18px] w-[7px] rounded-bl-[5px] border-b border-l border-border-strong"
          />
        )}
        {mark(MARK_SIZE.list)}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate leading-4">{name}</span>
          {detail && <span className="truncate text-[11px] leading-[14px] text-faint">{detail}</span>}
        </span>
        {extra}
        {said && <span className={`shrink-0 text-[11px] font-medium ${said.tone}`}>{said.word}</span>}
      </button>
    );
    if (!below) return row;
    return (
      <div className="flex flex-col">
        {row}
        <div style={depth > 0 ? { marginLeft: depth * 14 } : undefined}>{below}</div>
      </div>
    );
  }
  const compact = look === 'rail';
  return (
    <button
      {...shared}
      title={compact ? title : undefined}
      className={`flex press flex-col items-center rounded-[10px] text-[11px] leading-[15px] ${
        compact ? 'p-1.5' : 'gap-1 px-0.5 pt-2 pb-1.5'
      } ${chip}`}
    >
      {mark(MARK_SIZE[look])}
      {!compact && (
        <span title={title} className="line-clamp-2 min-h-[30px] max-w-full text-center break-words">
          {depth > 0 && (
            <ArrowElbowDownRightIcon title="Delegated" className="mr-0.5 inline size-3 align-[-2px] text-faint" />
          )}
          {tag}
          {name}
        </span>
      )}
    </button>
  );
}
