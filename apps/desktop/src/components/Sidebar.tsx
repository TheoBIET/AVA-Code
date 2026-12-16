import {
  CaretRightIcon,
  DotsThreeIcon,
  EyeIcon,
  FolderIcon,
  GearIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  PuzzlePieceIcon,
  SidebarSimpleIcon,
  SlidersHorizontalIcon,
  UserIcon,
  UsersIcon,
} from '@getnothing/icons';
import {
  type CSSProperties,
  type DragEvent,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { type Activity, useActivity } from '@/lib/activity';
import type { Project, RailEntry, ViewLayout } from '@/lib/api';
import { commandShortcut, VIEW_SLOTS } from '@/lib/commands';
import { useInbox } from '@/lib/inbox';
import { isMac } from '@/lib/platform';
import { type RailDrop, dropOnRail, normalizeRail } from '@/lib/rail';
import { categoryOf } from '@/lib/tasks';
import type { Agents } from '@/lib/useAgents';
import { layoutOf, nudgeSlot } from '@/lib/viewLayout';

import { ActivityBadge } from './ActivityBadge';
import { useTooltip } from './Floating';
import { unconnected, useIntegrationServers } from './IntegrationServers';
import { Logo } from './Logo';
import { type MenuItem, useOverlay } from './Overlay';
import { projectColor } from './ProjectBanner';
import { ProjectLogo } from './ProjectLogo';
import { isProjectAddon, PROJECT_ADDONS, PROJECT_TABS, type ProjectTab, useProjectAddons } from './projectTabs';
import { SidebarSectionHeader, useSidebarLayout } from './SessionGrid';
import { setSidebarFolded, sidebarSlotRef, sidebarViewsRef, useSidebarFolded } from './SidebarSlot';
import { IconButton } from './ui';
import { QuotaRings } from './UsageRings';
import { AddonsGallery, type Arrange, type ArrangeItem, DropLine, useSlotDrag, ViewsPopover } from './ViewsArrange';

type Props = {
  /** Projects whose logo is loading. */
  loadingIcons: ReadonlySet<string>;
  /** The right-click menu of a project. */
  projectMenu: (project: Project) => MenuItem[];
  projects: Project[];
  /** How the projects are arranged: order and folders. */
  rail: RailEntry[];
  onRail: (rail: RailEntry[]) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Whether the home page shows. */
  home: boolean;
  onHome: () => void;
  onCreate: () => void;
  /** Whether the settings are open. */
  settingsOpen: boolean;
  onOpenSettings: () => void;
  onOpenAgents: () => void;
  /** Whether the user's page shows. */
  profileOpen: boolean;
  /** The GitHub account, at the foot. */
  account: { name: string | null; login: string; avatarUrl: string | null } | null;
  onOpenProfile: () => void;
  /** The project on screen and its view; null on Home and on the user's page. */
  project: Project | null;
  tab: ProjectTab;
  onTab: (tab: ProjectTab) => void;
  /** Saves how the project's views are arranged; null goes back to the default. */
  onViews: (layout: ViewLayout | null) => void;
  /** Saves the project's add-ons, the whole list. */
  onAddons: (addons: string[]) => void;
  agents: Agents;
  onNewSession: () => void;
  onSearch: () => void;
  /** Folds the sidebar into its rail, or unfolds it (⌥⌘B). */
  onToggle: () => void;
  /** The rail: 56 px of icons, squircles and rings, so the work gets the window. */
  folded: boolean;
};

/**
 * Tooltips for the sidebar's icons, drawn on the page itself (the glass is a containing block for anything fixed
 * inside it): below in the full sidebar, to the right in the rail; flipped and slid to stay inside the window (the
 * account and the limits sit at the very bottom).
 */
function useTips(side: 'below' | 'right') {
  const { tipProps, hide, node } = useTooltip({
    side: side === 'right' ? 'right' : 'bottom',
    className: 'px-2.5 py-1.5 font-medium',
  });
  // Folding or unfolding moves every icon: a tooltip left from before would point at nothing.
  const [lastSide, setLastSide] = useState(side);
  if (side !== lastSide) {
    setLastSide(side);
    hide();
  }
  return { tipProps, setTip: (_tip: null) => hide(), node };
}

/**
 * The sidebar, a floating pane of glass: Home on its own above the projects' squircles (New project the + ending their
 * row), search, the views (all of a project's, or Home's own), the project's sessions, the agents' limits as
 * rings and you. Folded (⌥⌘B, one choice for every view) it is a 56 px rail of the same things as icons.
 * Every mark in it is one size (`mark-sm` in the sidebar, `mark-md` in the rail), so the column lines up.
 */
export function Sidebar(props: Props) {
  const { folded, project, home, profileOpen, settingsOpen } = props;
  const { tipProps, setTip, node: tipNode } = useTips(folded ? 'right' : 'below');
  useLayoutEffect(() => setSidebarFolded(folded), [folded]);

  const onPage = !home && !profileOpen && !settingsOpen;
  const homeCurrent = home && !settingsOpen && !profileOpen;
  // What needs the user across the projects: a count on Home.
  const inbox = useInbox(props.projects);
  const tasksOpen = project
    ? project.tasks.filter(
        // Open: todo, started or in review (the backlog is not counted).
        (t) => !t.archived && t.parentId === null && !['backlog', 'done'].includes(categoryOf(project, t.status)),
      )
    : [];
  // The project's Inbox counts what in it needs the user, as Home's counts it across the projects.
  const projectInbox = project ? inbox.items.filter((i) => i.projectId === project.id).length : 0;
  const counts: Partial<Record<ProjectTab, number>> = { tasks: tasksOpen.length, inbox: projectInbox };
  const countOf = (id: ProjectTab) => (counts[id] ? String(counts[id]) : undefined);
  // Skills & MCP has a dot while the project's `.mcp.json` runs a service that is not connected in AVA.
  const [integrationServers] = useIntegrationServers(project);
  const mcpWaits = unconnected(integrationServers).length > 0;

  // A project's views as its user arranged them; Home lists its own through the views place (`SidebarSlot`).
  const { slots, added, chosen } = useProjectAddons(project);
  const tabOf = (id: ProjectTab) => PROJECT_TABS.find((t) => t.id === id);
  const items: Arrange['items'] = slots.flatMap((slot) => {
    const tab = tabOf(slot.id);
    return tab?.icon ? [{ ...slot, label: tab.label, icon: tab.icon, addon: isProjectAddon(slot.id) }] : [];
  });
  const nav: NavEntry[] = project
    ? slots
        .filter((slot) => slot.shown)
        .flatMap((slot, i) => {
          const tab = tabOf(slot.id);
          const key = VIEW_SLOTS[i];
          if (!tab?.icon) return [];
          return [
            {
              id: slot.id,
              label: tab.label,
              icon: tab.icon,
              current: onPage && props.tab === slot.id,
              count: countOf(slot.id),
              dot: (slot.id === 'skills' && mcpWaits) || (slot.id === 'inbox' && projectInbox > 0),
              shortcut: key ? commandShortcut(key) : undefined,
              onClick: () => props.onTab(slot.id),
            },
          ];
        })
    : [];
  // A project from before add-ons keeps the ones it listed; its first change of the views makes them its choice, so
  // a view no longer turns up on its own (Railway once linked).
  const choose = (next: ProjectTab[]) => props.onAddons(next);
  const keepAddons = () => !chosen && choose(added);
  const linked: Partial<Record<ProjectTab, boolean>> = {
    railway: Boolean(project?.railwayProjectId),
    cloudflare: Boolean(project?.cloudflareZoneId),
  };
  const arrange: Arrange = {
    items,
    locked: 'overview',
    custom: Boolean(project?.tabLayout),
    onChange: (next) => {
      keepAddons();
      props.onViews(layoutOf(next));
    },
    onReset: () => {
      keepAddons();
      props.onViews(null);
    },
    addons: {
      catalog: PROJECT_TABS.flatMap((tab) => {
        const description = PROJECT_ADDONS[tab.id];
        if (!description || !tab.icon) return [];
        const hint = linked[tab.id] ? 'Linked' : undefined;
        return [{ id: tab.id, label: tab.label, icon: tab.icon, description, added: added.includes(tab.id), hint }];
      }),
      onAdd: (id) => {
        if (!isProjectAddon(id)) return;
        choose([...added.filter((a) => a !== id), id]);
        props.onTab(id);
      },
      onRemove: (id) => {
        choose(added.filter((a) => a !== id));
        if (onPage && props.tab === id) props.onTab('overview');
      },
    },
  };

  const avatar = props.account?.avatarUrl ? (
    <img src={props.account.avatarUrl} alt="" className="size-full object-cover" draggable={false} />
  ) : (
    <UserIcon className="size-4" />
  );
  const toggleLabel = `${folded ? 'Unfold' : 'Fold'} the sidebar (${commandShortcut('toggleProjects') ?? ''})`;
  // A session starts from the sessions' + in a project; the button is Home's, for a new project.
  const newSession = 'New project';
  const hr = <hr aria-hidden className="my-2 h-px w-7 shrink-0 border-0 bg-border-strong" />;
  const views = project ? (
    <SidebarNav entries={nav} folded={folded} arrange={arrange} />
  ) : (
    // Home's views come in here.
    <div ref={sidebarViewsRef} className={folded ? 'contents' : 'flex shrink-0 flex-col'} />
  );

  if (folded) {
    return (
      <aside
        aria-label="Sidebar"
        className={`glass relative z-20 my-2 mr-2 ml-2 flex w-[56px] shrink-0 flex-col items-center rounded-glass pt-1 pb-2 ${isMac ? 'mt-11' : ''}`}
      >
        {/* Everything between the switcher and the foot scrolls, so a short window keeps the rings and you. */}
        <div className="flex min-h-0 w-full flex-1 [scrollbar-width:none] flex-col items-center gap-0.5 overflow-y-auto px-1.5 pt-1">
          <RailSwitcher {...props} tip={tipProps} onTip={setTip} />
          {hr}
          <div className="flex shrink-0 flex-col items-center gap-1">
            {!project && (
              <button
                type="button"
                aria-label={newSession}
                onClick={props.onNewSession}
                className="group grid size-target-md press place-items-center rounded-[12px]"
                {...tipProps(newSession)}
              >
                <span className="grid size-mark-md place-items-center bg-accent squircle text-on-accent shadow-[inset_0_1px_0_rgb(255_255_255/0.18)] group-hover:bg-accent-hover">
                  <PlusIcon className="size-4" />
                </span>
              </button>
            )}
            <button
              type="button"
              aria-label={`Search or jump to (${commandShortcut('palette') ?? ''})`}
              onClick={props.onSearch}
              className="group grid size-target-md press place-items-center rounded-[12px] text-faint hover:text-foreground"
              {...tipProps(`Search or jump to (${commandShortcut('palette') ?? ''})`)}
            >
              <span className="grid size-mark-md place-items-center bg-well squircle shadow-[inset_0_0_0_1px_var(--color-border-strong)] group-hover:bg-hover">
                <MagnifyingGlassIcon className="size-3.5" />
              </span>
            </button>
          </div>
          <div className="mt-1 flex shrink-0 flex-col items-center gap-1">{views}</div>
          {hr}
          {/* The project on screen puts its sessions here (SidebarSlot). */}
          <div ref={sidebarSlotRef} className="w-full" />
        </div>

        <div className="flex shrink-0 flex-col items-center gap-1.5 pt-2">
          <QuotaRings agents={props.agents} projects={props.projects} onOpenAgents={props.onOpenAgents} folded />
          <SideButton rail label={toggleLabel} onClick={props.onToggle} tip={tipProps}>
            <SidebarSimpleIcon className="size-5" />
          </SideButton>
          <SideButton rail label="Settings" current={settingsOpen} onClick={props.onOpenSettings} tip={tipProps}>
            <GearIcon className="size-5" />
          </SideButton>
          <button
            type="button"
            aria-label="Your profile"
            aria-current={profileOpen ? 'page' : undefined}
            onClick={props.onOpenProfile}
            className="grid size-target-md press place-items-center rounded-[12px] text-muted hover:bg-hover"
            {...tipProps(`Your profile (${commandShortcut('profile') ?? ''})`)}
          >
            <span className="grid size-mark-md place-items-center overflow-hidden bg-active squircle">{avatar}</span>
          </button>
        </div>
        {tipNode}
      </aside>
    );
  }

  return (
    <aside
      aria-label="Sidebar"
      className="glass relative z-20 my-2 mr-2 ml-2 flex w-[248px] shrink-0 flex-col rounded-glass px-2 pb-2"
    >
      {/* The traffic lights' row: Home on its own, a labelled pill, apart from the projects' squircles. Linux has its
          own title bar above the window, so no lights. */}
      <div
        data-tauri-drag-region
        className={`flex h-11 shrink-0 items-center gap-1 pr-1.5 ${isMac ? 'pl-[66px]' : 'pl-1'}`}
      >
        <HomeButton
          current={homeCurrent}
          folded={false}
          onClick={props.onHome}
          tip={tipProps}
          waiting={inbox.items.length}
        />
        <div data-tauri-drag-region className="h-full flex-1" />
        <SideButton label={toggleLabel} onClick={props.onToggle} tip={tipProps}>
          {/* The sidebar is open: its panel drawn filled in, as the explorer's toggle (the folded rail's is empty). */}
          <SidebarSimpleIcon variant="duotone" className="size-4" />
        </SideButton>
      </div>

      {/* New project is the + at the end of the projects' row. */}
      <Projects {...props} tip={tipProps} onTip={setTip} />

      <button
        type="button"
        onClick={props.onSearch}
        className="mx-0.5 mb-2 flex h-target-sm shrink-0 press items-center gap-2 rounded-control bg-well px-2 text-faint shadow-[inset_0_0_0_1px_var(--color-border)] hover:text-muted"
      >
        <MagnifyingGlassIcon className="size-3.5" />
        <span className="flex-1 text-left">Search or jump to…</span>
        <kbd className="font-sans text-[11px] tracking-wide">{commandShortcut('palette')}</kbd>
      </button>

      {views}

      {/* The project on screen puts its sessions here (SidebarSlot). */}
      <div ref={sidebarSlotRef} className="-mx-0.5 min-h-0 overflow-y-auto px-0.5" />

      <div className="min-h-2 flex-1" />

      <QuotaRings agents={props.agents} projects={props.projects} onOpenAgents={props.onOpenAgents} />
      <div className="flex shrink-0 items-center gap-2.5 pt-1 pr-1 pl-1.5">
        <button
          type="button"
          onClick={props.onOpenProfile}
          aria-current={profileOpen ? 'page' : undefined}
          className="flex min-w-0 flex-1 press items-center gap-2.5 rounded-control text-left"
        >
          <span className="grid size-mark-sm shrink-0 place-items-center overflow-hidden bg-active squircle text-muted">
            {avatar}
          </span>
          <span className="flex min-w-0 flex-col">
            <b className="truncate font-medium">
              {props.account ? (props.account.name ?? props.account.login) : 'You'}
            </b>
            <small className="truncate text-[11px] text-faint">
              {props.account ? `@${props.account.login}` : 'Connect GitHub in Settings'}
            </small>
          </span>
        </button>
        <SideButton label="Settings" current={settingsOpen} onClick={props.onOpenSettings} tip={tipProps}>
          <GearIcon className="size-4" />
        </SideButton>
      </div>
      {tipNode}
    </aside>
  );
}

/**
 * Home: not one more squircle among the projects but a place of its own, the app icon picked in Appearance cut round.
 * In the full sidebar a labelled pill in the traffic lights' row; in the rail a circle above the projects, a hairline
 * between, ringed in the window's light while Home shows.
 */
function HomeButton({
  current,
  folded,
  onClick,
  tip,
  waiting = 0,
}: {
  current: boolean;
  folded: boolean;
  onClick: () => void;
  tip: (label: string) => object;
  /** The inbox's count: what needs the user across the projects. */
  waiting?: number;
}) {
  const label = `Home (${commandShortcut('home') ?? ''})${waiting > 0 ? `, ${inboxWords(waiting)}` : ''}`;
  if (folded) {
    return (
      <button
        type="button"
        aria-label="Home"
        aria-current={current ? 'page' : undefined}
        onClick={onClick}
        style={current ? selectedTile(HOME_LIGHT) : undefined}
        className={`${TILE} size-target-md rounded-full ${current ? '' : 'hover:bg-hover'}`}
        {...tip(label)}
      >
        <RailPill selected={current} />
        <Logo className={`pointer-events-none size-mark-md ${LIFT}`} />
        <InboxCount count={waiting} />
      </button>
    );
  }
  return (
    <button
      type="button"
      aria-current={current ? 'page' : undefined}
      onClick={onClick}
      style={current ? selectedTile(HOME_LIGHT) : undefined}
      className={`group flex h-target-sm shrink-0 press items-center gap-2 rounded-full pr-3 pl-[3px] font-medium transition-[background-color,box-shadow] duration-150 ${
        current ? 'text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
      }`}
      {...tip(label)}
    >
      <span className="relative">
        <Logo className={`pointer-events-none size-mark-sm ${LIFT}`} />
        <InboxCount count={waiting} size={14} />
      </span>
      Home
    </button>
  );
}

const inboxWords = (count: number) => (count === 1 ? '1 thing needs you' : `${count} things need you`);

/** The inbox's count on Home's logo, as Discord counts mentions on a server: coral, ringed in what it sits on. */
function InboxCount({ count, size = 16 }: { count: number; size?: number }) {
  if (count <= 0) return null;
  return (
    <span
      role="img"
      aria-label={inboxWords(count)}
      style={{
        height: size,
        minWidth: size,
        fontSize: Math.round(size * 0.66),
        boxShadow: '0 0 0 2px var(--color-glass-ring)',
      }}
      className="num pointer-events-none absolute -right-1 -bottom-1 z-[1] inline-flex items-center justify-center rounded-full bg-danger px-[3px] leading-none font-bold text-on-danger"
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

/** How long the rail's switcher stays unfolded, untouched, before it folds back. */
const SWITCHER_IDLE = 4000;

/**
 * The rail's top: the current project's logo alone (Home's on Home). A click unfolds the others under it like a
 * shutter (Home, the projects and folders, New project), where they still drag and fold as in the row; picking one
 * switches and folds it back, as do a click elsewhere, Escape, or a few seconds untouched. Enter or Space opens, the
 * arrows move, Enter picks. A dot on its top left says another project needs you, so folding hides nothing.
 */
function RailSwitcher(props: Props & { tip: (label: string) => object; onTip: (tip: null) => void }) {
  const { projects, selectedId, home, settingsOpen, profileOpen, loadingIcons, projectMenu, tip, onTip } = props;
  const { openMenu, menuKey } = useOverlay();
  const activity = useActivity();
  const inbox = useInbox(projects);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  // The idle fold waits while the pointer is over the switcher or a project is being dragged.
  const hovered = useRef(false);
  const dragging = useRef(false);

  const current = home ? null : (projects.find((p) => p.id === selectedId) ?? null);
  const lit = !settingsOpen && !profileOpen;
  const doing = current ? activity.project(current) : null;
  const elsewhere = activity.projects(projects.filter((p) => p.id !== current?.id));
  const call = elsewhere && elsewhere.kind !== 'working' ? elsewhere : null;

  const arm = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!hovered.current && !dragging.current) setOpen(false);
    }, SWITCHER_IDLE);
  };
  // A click anywhere else folds it back.
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!(event.target instanceof Node && root.current?.contains(event.target))) setOpen(false);
    };
    document.addEventListener('pointerdown', away, true);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      window.clearTimeout(timer.current);
    };
  }, [open]);

  /** The buttons a keyboard can reach: the current one, and the others while they show. */
  const reachable = () =>
    [...(root.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])].filter((b) => !b.closest('[inert]'));
  /** Picking one switches and folds back; the keyboard stays on the switcher. */
  const pick = (go: () => void) => {
    const keyboard = root.current?.contains(document.activeElement) ?? false;
    go();
    setOpen(false);
    if (keyboard) requestAnimationFrame(() => head.current?.focus());
  };
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (open) arm();
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      head.current?.focus();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (!open) {
      if (event.key === 'ArrowDown') {
        setOpen(true);
        arm();
        requestAnimationFrame(() => reachable()[1]?.focus());
      }
      return;
    }
    const buttons = reachable();
    const at = buttons.findIndex((b) => b === document.activeElement);
    const next = event.key === 'ArrowDown' ? at + 1 : at - 1;
    buttons[(next + buttons.length) % buttons.length]?.focus();
  }

  let name = current?.name ?? 'Home';
  if (current?.shared) name = `${name} · shared`;
  const label = [name, doing?.label, call && `elsewhere: ${call.label}`, open ? null : 'switch project']
    .filter(Boolean)
    .join(' · ');
  return (
    <div
      ref={root}
      onKeyDown={onKeyDown}
      onPointerEnter={() => {
        hovered.current = true;
      }}
      onPointerLeave={() => {
        hovered.current = false;
        if (open) arm();
      }}
      onDragStart={() => {
        dragging.current = true;
      }}
      onDragEnd={() => {
        dragging.current = false;
        if (open) arm();
      }}
      className="flex shrink-0 flex-col items-center self-stretch"
    >
      <button
        ref={head}
        type="button"
        aria-label={current ? current.name : 'Home'}
        aria-expanded={open}
        aria-controls={listId}
        aria-current={lit ? 'page' : undefined}
        onClick={() => {
          onTip(null);
          setOpen(!open);
          arm();
        }}
        onContextMenu={(e) => {
          if (!current) return;
          onTip(null);
          openMenu(e, projectMenu(current));
        }}
        onKeyDown={(e) => current && menuKey(e, () => projectMenu(current)) && onTip(null)}
        style={lit ? selectedTile(current ? projectColor(current) : HOME_LIGHT) : undefined}
        className={`${TILE} ${current ? RAIL_TILE : 'size-target-md rounded-full'} ${lit ? '' : 'hover:bg-hover'}`}
        {...tip(label)}
      >
        <RailPill selected={lit} />
        {current ? (
          <ProjectLogo
            project={current}
            loading={loadingIcons.has(current.id)}
            className={`pointer-events-none size-mark-md bg-active text-[14px] ${LIFT}`}
          />
        ) : (
          <Logo className={`pointer-events-none size-mark-md ${LIFT}`} />
        )}
        {!current && <InboxCount count={inbox.items.length} />}
        {current?.shared && <SharedBadge />}
        <ActivityBadge activity={doing} size={16} />
        {call && (
          <span
            aria-hidden
            className={`pointer-events-none absolute -top-0.5 -left-0.5 size-2.5 rounded-full shadow-[0_0_0_2px_var(--color-glass-ring)] ${
              call.kind === 'asking' ? 'bg-danger' : 'bg-warning'
            }`}
          />
        )}
      </button>
      {/* The others, under a shutter; the full rail's width, so their pills and badges are not cut. */}
      <div id={listId} className="shutter -mx-1.5 self-stretch" data-open={open ? '' : undefined} inert={!open}>
        <div>
          <div className="flex flex-col items-center gap-1 px-1.5 pt-1">
            {current && (
              <div className="shutter-item">
                <HomeButton
                  current={false}
                  folded
                  onClick={() => pick(props.onHome)}
                  tip={tip}
                  waiting={inbox.items.length}
                />
              </div>
            )}
            <Projects
              {...props}
              exclude={current?.id ?? null}
              onSelect={(id) => pick(() => props.onSelect(id))}
              onCreate={() => pick(props.onCreate)}
              tip={tip}
              onTip={onTip}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/** A shared project's mark, on the top right of its logo. */
function SharedBadge() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute -top-1 -right-1 grid size-4 place-items-center rounded-full bg-glass-ring shadow-[0_0_0_1.5px_var(--color-surface)]"
    >
      <UsersIcon className="size-2.5 text-foreground" />
    </span>
  );
}

/** Home's colour: the window's light there, iris. */
const HOME_LIGHT = 'var(--ava-project)';

export type NavEntry = {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  current: boolean;
  /** Not open yet (a view that cannot open yet). */
  disabled?: boolean;
  count?: string;
  /** Quiet words on the right. */
  detail?: string;
  /** Something there waits for the user: a dot on its icon. */
  dot?: boolean;
  shortcut?: string;
  onClick: (el: HTMLElement) => void;
};

/** Where the views' layout (grid or list) is remembered: one choice for a project's and Home's. */
const VIEWS_LAYOUT_KEY = 'ava.views.layout';
/** Whether the hidden views' section is unfolded. */
const HIDDEN_OPEN_KEY = 'ava.views.hiddenOpen';

/**
 * A list of views: 30 px rows on glass, their shortcut on hover, or a grid of icons, four to a row, their names in the
 * tooltip; folded into the rail, icons with a tooltip. The arrow keys move between them, Home and End to the ends.
 * With `arrange` it has a header (grid or list, a + that opens the add-ons' gallery, a menu with Customize views…),
 * the user drags a view to its place, or right-clicks it (Hide, or Remove add-on; Move up or down; Customize views…),
 * and the hidden views wait under it in a folded section, each shown again in one click.
 */
export function SidebarNav({
  entries,
  folded: foldedProp,
  arrange,
}: {
  entries: NavEntry[];
  folded?: boolean;
  arrange?: Arrange;
}) {
  const railFolded = useSidebarFolded();
  const folded = foldedProp ?? railFolded;
  const [layout, setLayout] = useSidebarLayout(VIEWS_LAYOUT_KEY, entries.length, 'list');
  const grid = !folded && Boolean(arrange) && layout === 'grid';
  const { tipProps, setTip, node } = useTips(folded ? 'right' : 'below');
  const { openMenu, openMenuAt } = useOverlay();
  const nav = useRef<HTMLElement>(null);
  const [customizing, setCustomizing] = useState<DOMRect | null>(null);
  const [gallery, setGallery] = useState<DOMRect | null>(null);
  const [hiddenOpen, setHiddenOpen] = useState(() => localStorage.getItem(HIDDEN_OPEN_KEY) === 'open');
  const items = arrange?.items ?? [];
  const hidden = items.filter((i) => !i.shown);
  const drag = useSlotDrag(items, (next) => arrange?.onChange(next), grid ? 'x' : 'y');
  const customize = () => nav.current && setCustomizing(nav.current.getBoundingClientRect());
  // The + opens the add-ons' gallery; a list of views without add-ons gets Customize views.
  const addons = arrange?.addons;
  const openGallery = () => {
    if (!nav.current) return;
    if (addons) setGallery(nav.current.getBoundingClientRect());
    else customize();
  };
  const show = (id: string) => arrange?.onChange(items.map((i) => (i.id === id ? { ...i, shown: true } : i)));
  const toggleHidden = () => {
    localStorage.setItem(HIDDEN_OPEN_KEY, hiddenOpen ? 'closed' : 'open');
    setHiddenOpen(!hiddenOpen);
  };
  function menuOf(id: string): MenuItem[] {
    if (!arrange) return [];
    const shown = items.filter((i) => i.shown);
    const at = shown.findIndex((i) => i.id === id);
    const addon = items.find((i) => i.id === id)?.addon && addons;
    return [
      addon
        ? { label: 'Remove add-on', onSelect: () => addon.onRemove(id) }
        : {
            label: 'Hide',
            disabled: id === arrange.locked,
            onSelect: () => arrange.onChange(items.map((i) => (i.id === id ? { ...i, shown: false } : i))),
          },
      {
        label: grid ? 'Move left' : 'Move up',
        disabled: at <= 0,
        onSelect: () => arrange.onChange(nudgeSlot(items, id, -1)),
      },
      {
        label: grid ? 'Move right' : 'Move down',
        disabled: at === -1 || at >= shown.length - 1,
        onSelect: () => arrange.onChange(nudgeSlot(items, id, 1)),
      },
      'separator',
      { label: 'Customize views…', onSelect: customize },
      ...(addons ? [{ label: 'Add-ons…', onSelect: openGallery }] : []),
    ];
  }
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const at = buttons.findIndex((b) => b === document.activeElement);
    const keys: Record<string, number> = { Home: 0, End: buttons.length - 1 };
    if (grid) {
      Object.assign(keys, { ArrowRight: at + 1, ArrowLeft: at - 1, ArrowDown: at + 4, ArrowUp: at - 4 });
    } else {
      Object.assign(keys, { ArrowDown: at + 1, ArrowUp: at - 1 });
    }
    const next = keys[event.key];
    if (next === undefined || at === -1) return;
    event.preventDefault();
    const target = grid ? Math.max(0, Math.min(buttons.length - 1, next)) : (next + buttons.length) % buttons.length;
    buttons[target]?.focus();
  }
  return (
    <nav
      ref={nav}
      aria-label="Views"
      className={`flex shrink-0 flex-col ${folded ? 'items-center' : ''} ${arrange && !folded ? 'pb-1' : ''}`}
    >
      {arrange && !folded && (
        <SidebarSectionHeader title="Views" layout={layout} onLayout={setLayout}>
          <IconButton
            label="View options"
            size="sm"
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              openMenuAt(box.left, box.bottom + 4, [
                { label: 'Customize views…', icon: SlidersHorizontalIcon, onSelect: customize },
                ...(addons ? [{ label: 'Add-ons…', icon: PuzzlePieceIcon, onSelect: openGallery }] : []),
                {
                  label: hiddenOpen ? 'Fold the hidden views' : 'Show the hidden views',
                  icon: EyeIcon,
                  disabled: hidden.length === 0,
                  onSelect: toggleHidden,
                },
                'separator',
                { label: 'Reset to default', disabled: !arrange.custom, onSelect: arrange.onReset },
              ]);
            }}
          >
            <DotsThreeIcon className="size-3.5!" />
          </IconButton>
          <IconButton label={addons ? 'Add-ons' : 'Add a view'} size="sm" onClick={openGallery}>
            <PlusIcon className="size-3.5!" />
          </IconButton>
        </SidebarSectionHeader>
      )}
      <div
        role="group"
        aria-label="Views listed"
        onKeyDown={onKeyDown}
        className={
          grid
            ? 'grid grid-cols-4 justify-items-center gap-0.5 px-0.5'
            : `flex flex-col ${folded ? 'items-center' : 'gap-px'}`
        }
      >
        {entries.map((entry) => {
          const row = grid ? (
            <NavTile entry={entry} tip={tipProps} />
          ) : (
            <NavRow entry={entry} folded={folded} tip={tipProps} />
          );
          if (!arrange) return <Fragment key={entry.id}>{row}</Fragment>;
          const props = drag.props(entry.id);
          return (
            <div
              key={entry.id}
              {...props}
              onDragStart={(e) => {
                setTip(null);
                props.onDragStart(e);
              }}
              onContextMenu={(e) => {
                setTip(null);
                openMenu(e, menuOf(entry.id));
              }}
              className={`relative ${folded || grid ? '' : 'w-full'} ${drag.dragging === entry.id ? 'opacity-40' : ''}`}
            >
              {drag.drop?.id === entry.id && <DropLine at={drag.drop.after ? 'after' : 'before'} vertical={grid} />}
              {row}
            </div>
          );
        })}
      </div>
      {arrange && !folded && hidden.length > 0 && (
        <section aria-label="Hidden views" className="flex flex-col">
          <button
            type="button"
            aria-expanded={hiddenOpen}
            onClick={toggleHidden}
            className="flex h-[26px] press items-center gap-1.5 self-start rounded-control pr-2 pl-2 text-[11px] font-medium text-faint hover:text-muted"
          >
            <CaretRightIcon className={`size-3 transition-transform ${hiddenOpen ? 'rotate-90' : ''}`} />
            Hidden
            <span className="num font-normal">{hidden.length}</span>
          </button>
          {hiddenOpen && (
            <div className={grid ? 'grid grid-cols-4 justify-items-center gap-0.5 px-0.5' : 'flex flex-col gap-px'}>
              {hidden.map((item) => (
                <HiddenView key={item.id} item={item} grid={grid} tip={tipProps} onShow={() => show(item.id)} />
              ))}
            </div>
          )}
        </section>
      )}
      {node}
      {arrange && customizing && (
        <ViewsPopover arrange={arrange} anchor={customizing} onClose={() => setCustomizing(null)} />
      )}
      {addons && gallery && <AddonsGallery addons={addons} anchor={gallery} onClose={() => setGallery(null)} />}
    </nav>
  );
}

/** A hidden view under the listed ones, faint: a click lists it again, where it was. */
function HiddenView({
  item,
  grid,
  tip,
  onShow,
}: {
  item: ArrangeItem;
  grid: boolean;
  tip: (label: string) => object;
  onShow: () => void;
}) {
  const Icon = item.icon;
  const label = `Show ${item.label} in the sidebar`;
  if (grid)
    return (
      <button
        type="button"
        aria-label={label}
        onClick={onShow}
        className="grid size-target-md press place-items-center rounded-[12px] text-faint opacity-70 hover:bg-hover hover:text-foreground hover:opacity-100"
        {...tip(label)}
      >
        <Icon className="size-[18px]" />
      </button>
    );
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onShow}
      className="group flex h-[30px] w-full press items-center gap-2.5 rounded-control px-2 text-left text-faint hover:bg-hover hover:text-foreground"
    >
      <Icon className="size-4 shrink-0 opacity-70 group-hover:opacity-100" />
      <span className="flex-1 truncate">{item.label}</span>
      <span className="hidden items-center gap-1 text-[11px] group-hover:flex group-focus-visible:flex">
        <EyeIcon className="size-3.5" />
        Show
      </span>
    </button>
  );
}

/**
 * A view in the sidebar's grid: its icon alone on a 40 px tile, a lifted chip when open; its count as a small badge,
 * its name and shortcut in the tooltip.
 */
function NavTile({ entry, tip }: { entry: NavEntry; tip: (label: string) => object }) {
  const Icon = entry.icon;
  const label = [entry.label, entry.count && `${entry.count}`, entry.detail].filter(Boolean).join(' · ');
  const full = entry.shortcut ? `${label} (${entry.shortcut})` : label;
  return (
    <button
      type="button"
      aria-label={full}
      aria-current={entry.current ? 'page' : undefined}
      disabled={entry.disabled}
      onClick={(e) => entry.onClick(e.currentTarget)}
      className={`relative grid size-target-md shrink-0 press place-items-center rounded-[12px] disabled:pointer-events-none disabled:opacity-40 ${
        entry.current ? SELECTED : 'text-muted hover:bg-hover hover:text-foreground'
      }`}
      {...tip(full)}
    >
      <span className="relative">
        <Icon className="size-[18px]" />
        {entry.dot && !entry.count && <NavDot />}
      </span>
      {entry.count && (
        <span
          aria-hidden
          className={`num pointer-events-none absolute top-0.5 right-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-[3px] text-[9.5px] leading-none font-semibold ${
            entry.dot ? 'bg-accent text-on-accent' : 'bg-active text-muted'
          }`}
        >
          {entry.count.length > 2 ? '99+' : entry.count}
        </span>
      )}
    </button>
  );
}

/** The dot of a view where something waits. */
function NavDot() {
  return <span aria-hidden className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-accent" />;
}

/**
 * A view: a 30 px row on glass, its shortcut on hover. Folded, a 20 px icon on the rail's 40 px target, muted until it
 * is the one open, which takes the ink and an iris bar on the rail's edge; its name and shortcut in the tooltip.
 */
function NavRow({ entry, folded, tip }: { entry: NavEntry; folded: boolean; tip: (label: string) => object }) {
  const Icon = entry.icon;
  if (folded) {
    const label = entry.shortcut ? `${entry.label} (${entry.shortcut})` : entry.label;
    return (
      <button
        type="button"
        aria-label={label}
        aria-current={entry.current ? 'page' : undefined}
        disabled={entry.disabled}
        onClick={(e) => entry.onClick(e.currentTarget)}
        className={`relative grid size-target-md shrink-0 press place-items-center rounded-[12px] transition-colors duration-[120ms] disabled:opacity-40 ${
          entry.current ? 'text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
        }`}
        {...tip(label)}
      >
        {entry.current && (
          <span aria-hidden className="absolute top-2.5 bottom-2.5 -left-2 w-0.5 rounded-r-full bg-accent" />
        )}
        <span className="relative">
          <Icon className="size-5" />
          {entry.dot && <NavDot />}
        </span>
      </button>
    );
  }
  return (
    <button
      type="button"
      aria-current={entry.current ? 'page' : undefined}
      disabled={entry.disabled}
      onClick={(e) => entry.onClick(e.currentTarget)}
      className={`group flex h-[30px] w-full press items-center gap-2.5 rounded-control px-2 text-left disabled:pointer-events-none disabled:opacity-40 ${
        entry.current ? SELECTED : 'text-muted hover:bg-hover hover:text-foreground'
      }`}
    >
      <span className="relative shrink-0">
        <Icon className="size-4" />
        {entry.dot && <NavDot />}
      </span>
      <span className="flex-1 truncate">{entry.label}</span>
      {entry.detail && <span className="truncate text-[11px] text-faint">{entry.detail}</span>}
      {entry.count && <span className="num text-[11px] text-faint group-hover:hidden">{entry.count}</span>}
      {entry.shortcut && (
        <kbd className="hidden font-sans text-[11px] tracking-wide text-faint group-hover:inline group-focus-visible:inline">
          {entry.shortcut}
        </kbd>
      )}
    </button>
  );
}

/** A selected row or segment on glass: a lifted chip. */
const SELECTED =
  'bg-selected text-foreground shadow-[0_1px_2px_var(--ava-sel-drop),inset_0_0.5px_0_var(--ava-sel-rim)]';

/** An icon button of the sidebar: 28 px in the full sidebar, the rail's 40 px target in the rail (`rail`). */
function SideButton({
  label,
  current = false,
  disabled = false,
  rail = false,
  onClick,
  tip,
  children,
}: {
  label: string;
  current?: boolean;
  disabled?: boolean;
  rail?: boolean;
  onClick: (el: HTMLElement) => void;
  tip: (label: string) => object;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-current={current ? 'page' : undefined}
      disabled={disabled}
      onClick={(e) => onClick(e.currentTarget)}
      className={`grid shrink-0 press place-items-center disabled:opacity-40 ${rail ? 'size-target-md rounded-[12px]' : 'size-7 rounded-control'} ${
        current ? SELECTED : 'text-muted hover:bg-hover hover:text-foreground'
      }`}
      {...tip(label)}
    >
      {children}
    </button>
  );
}

const RAIL_DRAG = 'application/x-ava-rail';

/**
 * The projects as squircles, a row atop the sidebar (a column in the rail): drag one to move it, onto another to make
 * a folder; a folder folds into a squircle of its first four logos. The current one wears a ring in its own colour.
 * Both end with New project. In the rail they are what the switcher unfolds: the current project (`exclude`) is left
 * out, it sits above, and each item drops in a beat after the one before.
 */
function Projects({
  loadingIcons,
  projectMenu,
  projects,
  rail,
  onRail,
  selectedId,
  onSelect,
  home,
  onCreate,
  settingsOpen,
  profileOpen,
  folded,
  tip,
  onTip,
  exclude = null,
}: Props & {
  tip: (label: string) => object;
  onTip: (tip: null) => void;
  /** A project left out of the list: the one the rail's switcher shows on top. */
  exclude?: string | null;
}) {
  const { openMenu, menuKey } = useOverlay();
  const activity = useActivity();
  const entries = normalizeRail(rail, projects);
  const shown = entries.filter((e) => e.kind !== 'project' || e.id !== exclude);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<RailDrop | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string; x: number; y: number } | null>(null);

  const dragProps = (id: string, folder: boolean) => ({
    draggable: true,
    onDragStart: (e: DragEvent<HTMLElement>) => {
      onTip(null);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(RAIL_DRAG, id);
      setDragging(id);
    },
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!dragging || dragging === id) return;
      e.preventDefault();
      e.stopPropagation();
      const box = e.currentTarget.getBoundingClientRect();
      // Along the row, or down the rail.
      const at = folded ? (e.clientY - box.top) / box.height : (e.clientX - box.left) / box.width;
      const draggingFolder = entries.some((x) => x.id === dragging && x.kind === 'folder');
      let where: RailDrop['where'] = at < 0.5 ? 'before' : 'after';
      if (!draggingFolder && at > 0.25 && at < 0.75) where = 'onto';
      // An open folder takes projects onto its header only.
      if (folder && draggingFolder && where === 'onto') where = 'after';
      setDrop((d) => (d?.id === id && d.where === where ? d : { id, where }));
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (dragging && drop) onRail(dropOnRail(entries, dragging, drop, projects));
      setDragging(null);
      setDrop(null);
    },
  });

  // In the rail each item drops in a beat after the one above as the switcher unfolds.
  const stagger = (key: string, index: number, node: ReactNode) =>
    folded ? (
      <div key={key} className="shutter-item" style={{ '--shutter-i': index }}>
        {node}
      </div>
    ) : (
      node
    );

  const projectItem = (id: string) => {
    const project = projects.find((p) => p.id === id);
    if (!project) return null;
    const selected = !settingsOpen && !profileOpen && !home && project.id === selectedId;
    const hint = drop?.id === id ? drop.where : null;
    const color = projectColor(project);
    const doing = activity.project(project);
    const name = project.shared ? `${project.name} · shared` : project.name;
    return (
      <Slot key={project.id} drop={hint} folded={folded}>
        <button
          type="button"
          aria-label={project.name}
          aria-current={selected ? 'page' : undefined}
          onClick={() => onSelect(project.id)}
          onContextMenu={(e) => {
            onTip(null);
            openMenu(e, projectMenu(project));
          }}
          onKeyDown={(e) => menuKey(e, () => projectMenu(project)) && onTip(null)}
          {...dragProps(project.id, false)}
          style={selected ? selectedTile(color) : undefined}
          className={`${TILE} ${folded ? RAIL_TILE : ROW_TILE} ${selected ? '' : 'hover:bg-hover'} ${
            dragging === project.id ? 'opacity-40' : ''
          } ${hint === 'onto' ? 'ring-2 ring-accent' : ''}`}
          {...tip(doing ? `${name} · ${doing.label}` : name)}
        >
          {folded && <RailPill selected={selected} />}
          <ProjectLogo
            project={project}
            loading={loadingIcons.has(project.id)}
            className={`pointer-events-none bg-active ${folded ? 'size-mark-md text-[14px]' : 'size-mark-sm text-[12px]'} ${LIFT}`}
          />
          {project.shared && <SharedBadge />}
          <ActivityBadge activity={doing} size={folded ? 16 : 14} />
        </button>
      </Slot>
    );
  };

  return (
    <div
      role="navigation"
      aria-label="Projects"
      className={`shrink-0 gap-1 ${folded ? 'flex flex-col items-center' : `${ROW_GRID} px-0.5 pt-0.5 pb-2`}`}
      onDragEnd={() => {
        setDragging(null);
        setDrop(null);
      }}
    >
      {shown.map((entry, index) =>
        stagger(
          entry.id,
          index,
          entry.kind === 'project' ? (
            projectItem(entry.id)
          ) : (
            <FolderItem
              key={entry.id}
              folder={entry}
              folded={folded}
              projects={entry.projects.flatMap((id) => projects.find((p) => p.id === id) ?? [])}
              activity={activity.projects(entry.projects.flatMap((id) => projects.find((p) => p.id === id) ?? []))}
              loadingIcons={loadingIcons}
              selected={(() => {
                const inside =
                  !settingsOpen && !profileOpen && !home ? projects.find((p) => p.id === selectedId) : undefined;
                return inside && entry.projects.includes(inside.id) ? projectColor(inside) : null;
              })()}
              drop={drop?.id === entry.id ? drop.where : null}
              dragProps={dragProps(entry.id, true)}
              tip={tip}
              onToggle={() => onRail(entries.map((e) => (e.id === entry.id ? { ...entry, open: !entry.open } : e)))}
              onContextMenu={(e) => {
                onTip(null);
                const box = e.currentTarget.getBoundingClientRect();
                openMenu(e, [
                  {
                    label: 'Rename folder…',
                    onSelect: () => setRenaming({ id: entry.id, name: entry.name, x: box.left, y: box.bottom + 6 }),
                  },
                  {
                    label: entry.open ? 'Fold' : 'Unfold',
                    onSelect: () =>
                      onRail(entries.map((x) => (x.id === entry.id ? { ...entry, open: !entry.open } : x))),
                  },
                  'separator',
                  {
                    label: 'Ungroup',
                    onSelect: () =>
                      onRail(
                        entries.flatMap((x) =>
                          x.id === entry.id ? entry.projects.map((id) => ({ kind: 'project' as const, id })) : [x],
                        ),
                      ),
                  },
                ]);
              }}
            >
              {entry.open && entry.projects.map((id) => projectItem(id))}
            </FolderItem>
          ),
        ),
      )}
      {stagger(
        'new',
        shown.length,
        <Slot key="new" folded={folded}>
          <button
            type="button"
            aria-label="New project"
            onClick={onCreate}
            className={`${TILE} ${folded ? RAIL_TILE : ROW_TILE} text-faint hover:bg-hover hover:text-foreground`}
            {...tip(`New project (${commandShortcut('newProject') ?? ''})`)}
          >
            <span
              className={`grid place-items-center squircle shadow-[inset_0_0_0_1px_var(--color-border-strong)] ${
                folded ? 'size-mark-md' : 'size-mark-sm'
              }`}
            >
              <PlusIcon className={folded ? 'size-4' : 'size-3.5'} />
            </span>
          </button>
        </Slot>,
      )}

      {renaming &&
        createPortal(
          <form
            data-covers-browser
            style={{ left: renaming.x, top: renaming.y }}
            className="glass fixed z-50 animate-lift rounded-control p-1.5 glass-strong"
            onSubmit={(e) => {
              e.preventDefault();
              onRail(
                entries.map((x) =>
                  x.id === renaming.id && x.kind === 'folder' ? { ...x, name: renaming.name.trim() } : x,
                ),
              );
              setRenaming(null);
            }}
          >
            <input
              autoFocus
              aria-label="Folder name"
              placeholder="Folder name"
              value={renaming.name}
              onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
              onBlur={() => setRenaming(null)}
              onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)}
              className="relative z-[2] h-7 w-48 rounded-chip bg-hover px-2 text-[13px] outline-none placeholder:text-faint"
            />
          </form>,
          document.body,
        )}
    </div>
  );
}

/** A project's (or a folder's) place: a tile around its logo, which fills nearly all of it. */
const TILE =
  'group relative grid shrink-0 press place-items-center transition-[background-color,box-shadow] duration-150';
/** In the row atop the sidebar: the sidebar's 30 px target around a 24 px logo. */
const ROW_TILE = 'size-target-sm rounded-[10px]';
/** The projects atop the sidebar: five to a row, each centred in its column. */
const ROW_GRID = 'grid grid-cols-5 justify-items-center';
/** In the rail: its 40 px target around a 28 px logo. */
const RAIL_TILE = 'size-target-md rounded-[12px]';

/**
 * Discord's pill on the rail's edge: tall beside the item open, short on hover, none otherwise. It sits in the 8 px
 * between the rail's edge and a 40 px tile.
 */
function RailPill({ selected }: { selected: boolean }) {
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute top-1/2 -left-2 w-1 -translate-y-1/2 rounded-r-full bg-foreground transition-[height] duration-150 motion-reduce:transition-none ${
        selected ? 'h-6' : 'h-0 group-hover:h-3'
      }`}
    />
  );
}
/** The logo lifts a little on hover. */
const LIFT = 'transition-transform duration-150 group-hover:scale-[1.06] motion-reduce:transition-none';

/**
 * The selected tile, filled with the item's own colour: a soft gradient of it from the top left and a hairline of it,
 * so the current project reads at once, the same in light and dark, in the row and in the rail.
 */
function selectedTile(color: string): CSSProperties {
  return {
    background: `linear-gradient(135deg, color-mix(in oklab, ${color} 46%, transparent), color-mix(in oklab, ${color} 16%, transparent))`,
    boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${color} 55%, transparent), 0 1px 2px color-mix(in oklab, ${color} 30%, transparent)`,
  };
}

/** A squircle's place, with the line where a dragged one would land. */
function Slot({
  folded,
  drop = null,
  wide = false,
  children,
}: {
  folded: boolean;
  drop?: RailDrop['where'] | null;
  /** An open folder: the whole row in the sidebar's grid. */
  wide?: boolean;
  children: ReactNode;
}) {
  let line = '';
  if (drop === 'before')
    line = folded ? '-top-[4px] left-1/2 h-0.5 w-7 -translate-x-1/2' : '-left-[4px] top-1/2 w-0.5 h-7 -translate-y-1/2';
  if (drop === 'after')
    line = folded
      ? '-bottom-[4px] left-1/2 h-0.5 w-7 -translate-x-1/2'
      : '-right-[4px] top-1/2 w-0.5 h-7 -translate-y-1/2';
  return (
    <div className={`relative shrink-0 ${wide && !folded ? 'col-span-full justify-self-stretch' : ''}`}>
      {line && <span aria-hidden className={`pointer-events-none absolute rounded-full bg-accent ${line}`} />}
      {children}
    </div>
  );
}

/**
 * A folder of projects: folded, a squircle of its first four logos; unfolded, a tinted group with its projects after
 * a folder icon. Click to fold or unfold.
 */
function FolderItem({
  folder,
  folded,
  projects,
  activity,
  loadingIcons,
  selected,
  drop,
  dragProps,
  tip,
  onToggle,
  onContextMenu,
  children,
}: {
  folder: Extract<RailEntry, { kind: 'folder' }>;
  folded: boolean;
  projects: Project[];
  /** What the agents of its projects ask or do, on its corner while it is folded. */
  activity: Activity | null;
  loadingIcons: ReadonlySet<string>;
  /** The colour of the selected project inside, when the folder is folded over it. */
  selected: string | null;
  drop: RailDrop['where'] | null;
  dragProps: object;
  tip: (label: string) => object;
  onToggle: () => void;
  onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  children: ReactNode;
}) {
  const label = folder.name || projects.map((p) => p.name).join(', ');
  const ring = drop === 'onto' ? 'ring-2 ring-accent' : '';
  if (!folder.open) {
    return (
      <Slot folded={folded} drop={drop}>
        <button
          type="button"
          aria-label={`Folder: ${label}`}
          aria-expanded={false}
          onClick={onToggle}
          onContextMenu={onContextMenu}
          {...dragProps}
          {...tip(activity ? `${label} · ${activity.label}` : label)}
          style={selected ? selectedTile(selected) : undefined}
          className={`${TILE} ${folded ? RAIL_TILE : ROW_TILE} ${selected ? '' : 'bg-hover hover:bg-active'} ${ring}`}
        >
          {folded && <RailPill selected={selected !== null} />}
          {/* A mosaic of its first four projects' logos, each filling its quarter. */}
          <span className={`pointer-events-none grid grid-cols-2 gap-0.5 ${LIFT}`}>
            {projects.slice(0, 4).map((p) => (
              <ProjectLogo
                key={p.id}
                project={p}
                loading={loadingIcons.has(p.id)}
                className={`bg-active ${folded ? 'size-[13px] rounded-[4.5px] text-[8px]' : 'size-[11px] rounded-[4px] text-[7px]'}`}
              />
            ))}
          </span>
          <ActivityBadge activity={activity} size={folded ? 16 : 14} />
        </button>
      </Slot>
    );
  }
  return (
    <Slot folded={folded} drop={drop} wide>
      <div className={`gap-1 rounded-[14px] bg-hover p-0.5 ${folded ? 'flex flex-col items-center' : ROW_GRID}`}>
        <button
          type="button"
          aria-label={`Folder: ${label}`}
          aria-expanded
          onClick={onToggle}
          onContextMenu={onContextMenu}
          {...dragProps}
          {...tip(label)}
          className={`${TILE} ${folded ? RAIL_TILE : ROW_TILE} text-muted hover:bg-hover hover:text-foreground ${ring}`}
        >
          <FolderIcon
            className={`${folded ? 'size-5' : 'size-4'} ${LIFT}`}
            variant="duotone"
            style={{ '--nt-icon-duotone-opacity': 0.25 }}
          />
        </button>
        {children}
      </div>
    </Slot>
  );
}
