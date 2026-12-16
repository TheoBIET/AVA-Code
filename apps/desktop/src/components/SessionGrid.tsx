import { ArrowElbowDownRightIcon, CaretRightIcon, ListBulletsIcon, PlusIcon, SquaresFourIcon } from '@getnothing/icons';
import { type ReactNode, createContext, useContext, useState } from 'react';

import { type MenuItem, useOverlay } from './Overlay';
import { GRID_TILE, MARK, SIDEBAR_GRID, useSidebarFolded } from './SidebarSlot';
import { IconButton } from './ui';

/** A tile of the grid, a row of the list, or a mark alone in the folded sidebar's rail. */
export type SessionLook = 'grid' | 'list' | 'rail';
type Layout = Exclude<SessionLook, 'rail'>;

/** The mark's size in each look: the sidebar's one size, so sessions line up with the projects and the rings. */
const MARK_SIZE: Record<SessionLook, number> = { grid: MARK.lg, list: MARK.sm, rail: MARK.md };
const LISTBOX: Record<SessionLook, string> = {
  // The sidebar's grid, marks alone: five 40 px tiles to a row leave too little for a name.
  grid: SIDEBAR_GRID,
  list: 'flex flex-col gap-px px-0.5',
  rail: 'flex flex-col items-center gap-0.5',
};

/**
 * A sidebar section (the element around its header and items, `SECTION` in its class): its header's buttons show while
 * the pointer is over it or the focus is inside it.
 */
export const SECTION = 'group/section';

const Look = createContext<SessionLook>('grid');
/** How the `SessionGrid` around draws its items. */
export const useSessionLook = () => useContext(Look);

/** A sidebar section's layout: a grid of icons or a list of rows. */
export type SidebarLayout = Layout;

/**
 * The layout as last chosen; until one is, a list once there are more than a grid shows well (`fallback` says which
 * when given).
 */
export function useSidebarLayout(
  key: string,
  count: number,
  fallback?: SidebarLayout,
): [SidebarLayout, (layout: SidebarLayout) => void] {
  const [saved, setSaved] = useState(() => localStorage.getItem(key));
  let layout: Layout = fallback ?? (count > 5 ? 'list' : 'grid');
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
 * Sessions as the sidebar shows them: a titled grid of marks, five to a row (names in the tooltip, then a New tile), or a list of rows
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
  toolbar = null,
  defaultLayout,
}: {
  /** Between the header and the items, in the open sidebar: a filter. */
  toolbar?: ReactNode;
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
  /** The layout until the user picks one, when the count should not decide it. */
  defaultLayout?: SidebarLayout;
}) {
  const compact = useSidebarFolded();
  const [layout, setLayout] = useSidebarLayout(layoutKey, count, defaultLayout);
  const look: SessionLook = compact ? 'rail' : layout;
  return (
    <section aria-label={title} className={`${SECTION} ${compact ? 'flex flex-col items-center' : 'flex flex-col'}`}>
      {!compact && (
        <SidebarSectionHeader title={title} layout={layout} onLayout={setLayout}>
          <IconButton label={newLabel} size="sm" onClick={onNew}>
            <PlusIcon className="size-3.5!" />
          </IconButton>
        </SidebarSectionHeader>
      )}
      {!compact && toolbar}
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
              <div key={i} className={`grid place-items-center ${compact ? 'size-target-md' : GRID_TILE}`} aria-hidden>
                <div className={`skeleton rounded-[8px] ${compact ? 'size-mark-md' : 'size-mark-lg'}`} />
              </div>
            ),
          )}
        {look === 'grid' && (
          <button
            type="button"
            aria-label={newLabel}
            title={newLabel}
            onClick={onNew}
            className={`grid ${GRID_TILE} press place-items-center text-faint hover:bg-hover hover:text-foreground`}
          >
            <span className="grid size-mark-lg place-items-center squircle shadow-[inset_0_0_0_1px_var(--color-border-strong)]">
              <PlusIcon className="size-4" />
            </span>
          </button>
        )}
      </div>
      {!compact && after}
    </section>
  );
}

/**
 * One item of a `SessionGrid`: in the grid its mark alone, its name in the tooltip; in the list a row with a detail
 * under the name and its state in a word; selected, a lifted chip.
 */
export function SessionTile({
  selected,
  onSelect,
  mark,
  name,
  detail = null,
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
  // In the grid as in the rail, the mark alone: its name and what it is in the tooltip.
  const box = look === 'grid' ? `grid ${GRID_TILE} place-items-center` : 'flex items-center rounded-[10px] p-1.5';
  return (
    <button {...shared} title={title} className={`relative ${box} press ${chip}`}>
      {mark(MARK_SIZE[look])}
      {depth > 0 && look === 'grid' && (
        <ArrowElbowDownRightIcon
          aria-hidden
          className="pointer-events-none absolute -top-0.5 -left-0.5 size-3 rounded-full bg-glass-ring text-faint"
        />
      )}
    </button>
  );
}

/**
 * A fold among a `SessionGrid`'s items: its name and how many it holds, opened and closed in one click. A row of its
 * own in the list and the grid; in the rail, the count alone.
 */
export function SessionFold({
  label,
  count,
  open,
  onToggle,
  title,
}: {
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  title: string;
}) {
  const look = useSessionLook();
  if (look === 'rail')
    return (
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${label} (${count})`}
        title={title}
        onClick={onToggle}
        className="num grid h-6 press place-items-center rounded-control px-1.5 text-[11px] text-faint hover:bg-hover hover:text-foreground"
      >
        {open ? '−' : `+${count}`}
      </button>
    );
  return (
    <button
      type="button"
      aria-expanded={open}
      title={title}
      onClick={onToggle}
      className="col-span-full flex h-7 press items-center gap-1.5 self-stretch justify-self-stretch rounded-control px-2 text-left text-[11px] font-medium text-faint hover:bg-hover hover:text-muted"
    >
      <CaretRightIcon className={`size-3 shrink-0 transition-transform duration-[120ms] ${open ? 'rotate-90' : ''}`} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="num font-normal">{count}</span>
    </button>
  );
}

/**
 * A sidebar section's header: its title, then whether it shows as a grid or a list, then its own buttons (a +). The
 * buttons show only while the pointer is over the section or the focus is in it, as VS Code's view headers; the
 * keyboard still reaches them. The sessions, Home's conversations and the views share it.
 */
export function SidebarSectionHeader({
  title,
  layout,
  onLayout,
  children,
}: {
  title: string;
  layout: SidebarLayout;
  onLayout: (layout: SidebarLayout) => void;
  children?: ReactNode;
}) {
  return (
    <header className="flex items-center gap-1 pt-3.5 pr-0.5 pb-1.5 pl-2 text-[11px] font-medium text-faint">
      <span className="flex-1">{title}</span>
      <div className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-focus-within/section:opacity-100 group-hover/section:opacity-100 motion-reduce:transition-none">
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
              onClick={() => onLayout(id)}
              className={layout === id ? 'text-foreground' : 'text-faint'}
            >
              <Icon className="size-3.5!" />
            </IconButton>
          ))}
        </div>
        {children}
      </div>
    </header>
  );
}
