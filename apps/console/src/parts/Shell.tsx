import { IconButton } from '@ava/ui';
import {
  Activity,
  CircleDollarSign,
  FlaskConical,
  FolderKanban,
  LayoutDashboard,
  LogOut,
  type LucideIcon,
  Settings,
  Users,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { useLiveConnected } from '../live';
import { Link, paths, type Route } from '../router';
import { useSession } from '../session';
import { Avatar, LiveDot, SELECTED } from './kit';
import { Logo } from './Logo';

type Nav = { id: Route['page']; label: string; to: string; icon: LucideIcon; also?: Route['page'][] };

const NAV: Nav[] = [
  { id: 'overview', label: 'Overview', to: paths.overview, icon: LayoutDashboard },
  { id: 'projects', label: 'Projects', to: paths.projects, icon: FolderKanban, also: ['project'] },
  { id: 'people', label: 'People', to: paths.people, icon: Users },
  { id: 'costs', label: 'Costs', to: paths.costs, icon: CircleDollarSign },
  { id: 'activity', label: 'Activity', to: paths.activity, icon: Activity },
  { id: 'settings', label: 'Settings', to: paths.settings, icon: Settings },
];

function roleOf(session: { dev: boolean; isOwner: boolean }): string {
  if (session.dev) return 'Open to all';
  return session.isOwner ? 'Owner' : 'Admin';
}

/**
 * The console's frame: a slim pane of glass floating at the left (the AVA mark and the server, the pages, who is
 * signed in), and the page on the ground beside it, lit in iris from the top left.
 */
export function Shell({ route, children }: { route: Route; children: ReactNode }) {
  const session = useSession();
  const live = useLiveConnected();
  return (
    <div className="flex min-h-full">
      <div className="console-light" aria-hidden="true" />
      <aside className="sticky top-0 z-20 flex h-screen w-[232px] shrink-0 p-2 max-[1000px]:w-[212px]">
        <div className="glass relative flex w-full flex-col rounded-glass px-2 pt-3 pb-2">
          <Link
            to={paths.overview}
            className="flex items-center gap-2.5 rounded-control px-1.5 py-1 hover:bg-hover"
            aria-label="AVA Sync, overview"
          >
            <Logo className="size-8 shrink-0 drop-shadow-[0_1px_2px_rgb(0_0_0/0.2)]" />
            <span className="flex min-w-0 flex-col">
              <span className="text-[13px] leading-4 font-semibold">Sync server</span>
              <span className="truncate font-mono text-[11px] leading-4 text-faint">{window.location.host}</span>
            </span>
          </Link>

          <nav aria-label="Console" className="mt-5 flex flex-col gap-0.5">
            {NAV.map((item) => {
              const current = route.page === item.id || (item.also?.includes(route.page) ?? false);
              const Icon = item.icon;
              return (
                <Link
                  key={item.id}
                  to={item.to}
                  aria-current={current ? 'page' : undefined}
                  className={`flex h-8 press items-center gap-2.5 rounded-[8px] px-2 font-medium transition-colors duration-[120ms] ${
                    current ? SELECTED : 'text-muted hover:bg-hover hover:text-foreground'
                  }`}
                >
                  <Icon className={`size-4 shrink-0 ${current ? 'text-accent-text' : ''}`} aria-hidden="true" />
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="mt-auto flex flex-col gap-2">
            <div
              className="flex items-center gap-2 px-2 text-xs text-faint"
              title={live ? 'Figures update as things happen' : 'Reconnecting to the server…'}
            >
              <LiveDot on={live} />
              {live ? 'Live' : 'Reconnecting…'}
              <span className="num ml-auto">v{session.state.version}</span>
            </div>
            <div className="flex items-center gap-2.5 rounded-[10px] bg-well px-2 py-1.5 shadow-[inset_0_0_0_1px_var(--color-border)]">
              {session.dev ? (
                <span className="grid size-7 shrink-0 place-items-center bg-warning/20 squircle text-warning">
                  <FlaskConical className="size-4" aria-hidden="true" />
                </span>
              ) : (
                <Avatar login={session.login} size={28} />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] leading-4 font-medium">
                  {session.dev ? 'Development' : session.login}
                </span>
                <span className="truncate text-[11px] leading-4 text-faint">{roleOf(session)}</span>
              </span>
              {!session.dev && (
                <IconButton label="Sign out" size="sm" onClick={session.signOut}>
                  <LogOut />
                </IconButton>
              )}
            </div>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {session.dev && (
          <div className="sticky top-0 z-10 px-2 pt-2">
            <div
              role="status"
              className="flex items-center gap-2 rounded-control bg-warning/12 px-3 py-1.5 text-xs text-warning shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-warning)_28%,transparent)] backdrop-blur-md"
            >
              <FlaskConical className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="shrink-0 font-medium whitespace-nowrap">Development mode.</span>
              <span className="truncate text-warning/85">
                This server takes fixed tokens and its console is open to anyone who reaches it. Never expose it.
              </span>
            </div>
          </div>
        )}
        <main className="mx-auto w-full max-w-[1280px] min-w-0 flex-1 px-8 pt-8 pb-16 max-[1000px]:px-5">
          {children}
        </main>
      </div>
    </div>
  );
}
