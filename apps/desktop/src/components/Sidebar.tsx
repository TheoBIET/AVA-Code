import { Plus, Settings, UserRound } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import type { Project } from '@/lib/api';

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
  const { openMenu } = useOverlay();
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

      <nav aria-label="Projects" className="flex w-full flex-1 flex-col items-center gap-2 overflow-y-auto py-1">
        {projects.map((project) => {
          const selected = !settingsOpen && !profileOpen && !home && project.id === selectedId;
          return (
            <RailItem key={project.id} selected={selected}>
              <button
                type="button"
                aria-label={project.name}
                aria-current={selected ? 'page' : undefined}
                onClick={() => onSelect(project.id)}
                onContextMenu={(e) => {
                  setTip(null);
                  openMenu(e, projectMenu(project));
                }}
                className="block transition-transform duration-100 active:translate-y-px"
                {...tipProps(project.name)}
              >
                <ProjectLogo
                  project={project}
                  loading={loadingIcons.has(project.id)}
                  className="size-9 bg-active text-sm"
                />
              </button>
            </RailItem>
          );
        })}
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
function RailItem({ selected, children }: { selected: boolean; children: ReactNode }) {
  return (
    <div className="group relative flex w-full shrink-0 justify-center">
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
