import { Folder, Plus, Settings, UserRound, Users } from 'lucide-react';
import { type DragEvent, type ReactNode, useState } from 'react';

import type { Project, RailEntry } from '@/lib/api';
import { type RailDrop, dropOnRail, normalizeRail } from '@/lib/rail';

import { Logo } from './Logo';
import { type MenuItem, useOverlay } from './Overlay';
import { ProjectLogo } from './ProjectLogo';

/** What the main panel shows. */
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
  /** Whether the user's page shows. */
  profileOpen: boolean;
  /** The GitHub account's avatar, on the button of the user's page. */
  avatarUrl: string | null;
  onOpenProfile: () => void;
};

/**
 * A narrow rail of squircles, like Discord's server list: home, a rule, the projects' logos, a button for a new one, then the settings
 * and the user's page, shown as the GitHub account's avatar. Names show on hover; a pill on the left edge marks where you are.
 */
export function Sidebar({
  loadingIcons,
  projectMenu,
  projects,
  rail,
  onRail,
  selectedId,
  onSelect,
  home,
  onHome,
  onCreate,
  settingsOpen,
  onOpenSettings,
  profileOpen,
  avatarUrl,
  onOpenProfile,
}: Props) {
  // The tooltip lives outside the scrolling list, so the list never clips it.
  const [tip, setTip] = useState<{ label: string; top: number } | null>(null);
  const { openMenu, menuKey } = useOverlay();
  const entries = normalizeRail(rail, projects);
  // Drag and drop: a project or a folder moves between items; a project dropped onto another makes a folder.
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<RailDrop | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string; top: number } | null>(null);
  const dragProps = (id: string, folder: boolean) => ({
    draggable: true,
    onDragStart: (e: DragEvent<HTMLElement>) => {
      setTip(null);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(RAIL_DRAG, id);
      setDragging(id);
    },
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!dragging || dragging === id) return;
      e.preventDefault();
      e.stopPropagation();
      const box = e.currentTarget.getBoundingClientRect();
      const y = (e.clientY - box.top) / box.height;
      const draggingFolder = entries.some((x) => x.id === dragging && x.kind === 'folder');
      let where: RailDrop['where'] = y < 0.5 ? 'before' : 'after';
      if (!draggingFolder && y > 0.25 && y < 0.75) where = 'onto';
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
  const projectItem = (id: string) => {
    const project = projects.find((p) => p.id === id);
    if (!project) return null;
    const selected = !settingsOpen && !profileOpen && !home && project.id === selectedId;
    const hint = drop?.id === id ? drop.where : null;
    return (
      <RailItem key={project.id} selected={selected} drop={hint}>
        <button
          type="button"
          aria-label={project.name}
          aria-current={selected ? 'page' : undefined}
          onClick={() => onSelect(project.id)}
          onContextMenu={(e) => {
            setTip(null);
            openMenu(e, projectMenu(project));
          }}
          onKeyDown={(e) => menuKey(e, () => projectMenu(project)) && setTip(null)}
          {...dragProps(project.id, false)}
          className={`relative block rounded-[11px] transition-[transform,opacity,box-shadow] duration-100 active:translate-y-px ${
            dragging === project.id ? 'opacity-40' : ''
          } ${hint === 'onto' ? 'ring-2 ring-accent ring-offset-2 ring-offset-window' : ''}`}
          {...tipProps(project.shared ? `${project.name} · shared` : project.name)}
        >
          <ProjectLogo
            project={project}
            loading={loadingIcons.has(project.id)}
            className="pointer-events-none size-9 bg-active text-sm"
          />
          {project.shared && (
            <span
              aria-hidden
              className="pointer-events-none absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full bg-window"
            >
              <Users className="size-2.5 text-muted" />
            </span>
          )}
        </button>
      </RailItem>
    );
  };
  const tipProps = (label: string) => ({
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
      const box = e.currentTarget.getBoundingClientRect();
      setTip({ label, top: box.top + box.height / 2 });
    },
    onMouseLeave: () => setTip(null),
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      const box = e.currentTarget.getBoundingClientRect();
      setTip({ label, top: box.top + box.height / 2 });
    },
    onBlur: () => setTip(null),
  });

  return (
    <aside className="flex w-14 shrink-0 flex-col items-center">
      <div className="flex w-full flex-col items-center gap-2 pt-1">
        <RailItem selected={home && !settingsOpen && !profileOpen}>
          <button
            type="button"
            aria-label="Home"
            aria-current={home && !settingsOpen && !profileOpen ? 'page' : undefined}
            onClick={onHome}
            className="block transition-[transform,opacity] duration-100 hover:opacity-85 active:translate-y-px"
            {...tipProps('Home')}
          >
            <Logo className="pointer-events-none size-9" />
          </button>
        </RailItem>
        <hr aria-hidden="true" className="mb-1 h-0.5 w-7 rounded-full border-0 bg-border-strong" />
      </div>

      <nav
        aria-label="Projects"
        className="flex w-full flex-1 flex-col items-center gap-2 overflow-y-auto py-1"
        onDragEnd={() => {
          setDragging(null);
          setDrop(null);
        }}
      >
        {entries.map((entry) =>
          entry.kind === 'project' ? (
            projectItem(entry.id)
          ) : (
            <FolderItem
              key={entry.id}
              folder={entry}
              projects={entry.projects.flatMap((id) => projects.find((p) => p.id === id) ?? [])}
              loadingIcons={loadingIcons}
              selected={
                !settingsOpen && !profileOpen && !home && selectedId !== null && entry.projects.includes(selectedId)
              }
              drop={drop?.id === entry.id ? drop.where : null}
              dragProps={dragProps(entry.id, true)}
              tip={tipProps}
              onToggle={() => onRail(entries.map((e) => (e.id === entry.id ? { ...entry, open: !entry.open } : e)))}
              onContextMenu={(e) => {
                setTip(null);
                const box = e.currentTarget.getBoundingClientRect();
                openMenu(e, [
                  {
                    label: 'Rename folder…',
                    onSelect: () => {
                      setRenaming({ id: entry.id, name: entry.name, top: box.top + box.height / 2 });
                    },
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
        )}
        <RailItem selected={false}>
          <RailButton label="New project" onClick={onCreate} tip={tipProps}>
            <Plus className="size-[18px]" />
          </RailButton>
        </RailItem>
      </nav>

      <div className="flex w-full flex-col items-center gap-2 border-t border-border pt-2 pb-3">
        <RailItem selected={settingsOpen}>
          <RailButton label="Settings" current={settingsOpen} onClick={onOpenSettings} tip={tipProps}>
            <Settings className="size-[18px]" />
          </RailButton>
        </RailItem>
        <RailItem selected={profileOpen && !settingsOpen}>
          <RailButton
            label="Your profile"
            current={profileOpen && !settingsOpen}
            onClick={onOpenProfile}
            tip={tipProps}
            bare={Boolean(avatarUrl)}
          >
            {avatarUrl ? (
              <img src={avatarUrl} alt="" className="size-full object-cover" draggable={false} />
            ) : (
              <UserRound className="size-[18px]" />
            )}
          </RailButton>
        </RailItem>
      </div>

      {renaming && (
        <form
          style={{ top: renaming.top }}
          className="fixed left-[60px] z-40 -translate-y-1/2 animate-fade rounded-lg border border-border-strong bg-panel p-1.5 shadow-[0_4px_16px_rgb(0_0_0/0.2)]"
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
            className="h-7 w-48 rounded-md bg-hover px-2 text-[13px] outline-none placeholder:text-faint"
          />
        </form>
      )}

      {tip && (
        <div
          role="tooltip"
          style={{ top: tip.top }}
          className="pointer-events-none fixed left-[60px] z-40 -translate-y-1/2 animate-fade rounded-md border border-border-strong bg-panel px-2.5 py-1.5 font-medium whitespace-nowrap shadow-[0_4px_16px_rgb(0_0_0/0.2)]"
        >
          {tip.label}
        </div>
      )}
    </aside>
  );
}

/** A rail slot: the item, and the pill on the left edge, tall when selected and short on hover. */
function RailItem({
  selected,
  drop = null,
  children,
}: {
  selected: boolean;
  /** Where a dragged item would land: a line above or below. */
  drop?: RailDrop['where'] | null;
  children: ReactNode;
}) {
  return (
    <div className="group relative flex w-full shrink-0 justify-center">
      {(drop === 'before' || drop === 'after') && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute left-1/2 h-0.5 w-9 -translate-x-1/2 rounded-full bg-accent ${
            drop === 'before' ? '-top-[5px]' : '-bottom-[5px]'
          }`}
        />
      )}
      <span
        aria-hidden="true"
        className={`absolute top-1/2 left-0 w-1 -translate-y-1/2 rounded-r-full bg-foreground transition-all duration-150 ${
          selected ? 'h-7' : 'h-0 group-hover:h-3.5'
        }`}
      />
      {children}
    </div>
  );
}

function RailButton({
  label,
  current = false,
  bare = false,
  onClick,
  tip,
  children,
}: {
  label: string;
  current?: boolean;
  /** An image fills it: no tint behind, a ring when current. */
  bare?: boolean;
  onClick: () => void;
  tip: (label: string) => object;
  children: ReactNode;
}) {
  let tone = current ? 'bg-foreground text-panel' : 'bg-active text-muted hover:bg-border-strong hover:text-foreground';
  if (bare) tone = `bg-active ${current ? '' : 'opacity-85 hover:opacity-100'}`;
  return (
    <button
      type="button"
      aria-label={label}
      aria-current={current ? 'page' : undefined}
      onClick={onClick}
      className={`grid size-9 place-items-center overflow-hidden squircle transition-[color,background-color,opacity] duration-100 active:translate-y-px ${tone}`}
      {...tip(label)}
    >
      {children}
    </button>
  );
}

const RAIL_DRAG = 'application/x-ava-rail';

/**
 * A folder of projects, as Discord's: folded, a squircle of its first four logos; unfolded, a tinted column with its
 * projects under a folder icon. Click to fold or unfold.
 */
function FolderItem({
  folder,
  projects,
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
  projects: Project[];
  loadingIcons: ReadonlySet<string>;
  selected: boolean;
  drop: RailDrop['where'] | null;
  dragProps: object;
  tip: (label: string) => object;
  onToggle: () => void;
  onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  children: ReactNode;
}) {
  const label = folder.name || projects.map((p) => p.name).join(', ');
  const ring = drop === 'onto' ? 'ring-2 ring-accent ring-offset-2 ring-offset-window' : '';
  if (!folder.open) {
    return (
      <RailItem selected={selected} drop={drop}>
        <button
          type="button"
          aria-label={`Folder: ${label}`}
          aria-expanded={false}
          onClick={onToggle}
          onContextMenu={onContextMenu}
          {...dragProps}
          {...tip(label)}
          className={`grid size-9 grid-cols-2 place-content-center gap-0.5 rounded-[11px] bg-accent/15 p-1 transition-[transform,box-shadow] duration-100 hover:bg-accent/25 active:translate-y-px ${ring}`}
        >
          {projects.slice(0, 4).map((p) => (
            <ProjectLogo
              key={p.id}
              project={p}
              loading={loadingIcons.has(p.id)}
              className="pointer-events-none size-3.5 rounded-[4px] bg-active text-[6px]"
            />
          ))}
        </button>
      </RailItem>
    );
  }
  return (
    <div className="relative flex w-11 shrink-0 flex-col items-center gap-2 rounded-[14px] bg-accent/10 pb-1.5">
      {(drop === 'before' || drop === 'after') && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute left-1/2 h-0.5 w-9 -translate-x-1/2 rounded-full bg-accent ${
            drop === 'before' ? '-top-[5px]' : '-bottom-[5px]'
          }`}
        />
      )}
      <button
        type="button"
        aria-label={`Folder: ${label}`}
        aria-expanded
        onClick={onToggle}
        onContextMenu={onContextMenu}
        {...dragProps}
        {...tip(label)}
        className={`grid h-9 w-11 place-items-center rounded-[14px] text-accent transition-colors duration-100 hover:bg-accent/10 ${ring}`}
      >
        <Folder className="size-[18px]" fill="currentColor" fillOpacity={0.25} />
      </button>
      {children}
    </div>
  );
}
