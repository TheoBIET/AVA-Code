import { GitHubMark, Input, PLATE_ROWS, Reveal } from '@ava/ui';
import { ChevronRight, Search, Share2 } from 'lucide-react';
import { useMemo, useState } from 'react';

import { api, type ProjectSummary } from '../api';
import { formatCost, STATUSES } from '../format';
import { useData } from '../live';
import {
  Ago,
  AvatarStack,
  ColumnHead,
  Empty,
  ErrorNote,
  LiveDot,
  PageHeader,
  ProjectMark,
  RowsSkeleton,
  Segmented,
  StatusBar,
} from '../parts/kit';
import { Link, paths } from '../router';

type Sort = 'activity' | 'cost' | 'name';

const GRID =
  'grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_88px] items-center gap-4 lg:grid-cols-[minmax(0,1.6fr)_96px_minmax(0,1.1fr)_88px_96px_92px]';

/** Every shared project on the server, its people, its board's progress, its agents and its cost. */
export function Projects() {
  const { data, error, reload } = useData('projects', api.projects);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('activity');

  const list = useMemo(() => {
    const words = query.trim().toLowerCase();
    const found = (data?.projects ?? []).filter(
      (p) => !words || p.name.toLowerCase().includes(words) || (p.repo ?? '').toLowerCase().includes(words),
    );
    return found.sort((a, b) => {
      if (sort === 'cost') return b.cost - a.cost;
      if (sort === 'name') return a.name.localeCompare(b.name);
      return (b.lastActivity ?? b.createdAt) - (a.lastActivity ?? a.createdAt);
    });
  }, [data, query, sort]);

  const working = data?.projects.reduce((sum, p) => sum + p.working, 0) ?? 0;

  return (
    <>
      <PageHeader
        title="Projects"
        subtitle={
          data
            ? `${data.projects.length} shared project${data.projects.length === 1 ? '' : 's'} · ${working} agent${working === 1 ? '' : 's'} working · cost over ${data.costDays} days`
            : 'The shared projects on this server.'
        }
        actions={
          data &&
          data.projects.length > 0 && (
            <>
              <label className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2.5 size-4 text-faint" aria-hidden="true" />
                <span className="sr-only">Find a project</span>
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Find a project"
                  className="h-7 w-52 pl-8"
                />
              </label>
              <Segmented
                label="Sort by"
                value={sort}
                onChange={setSort}
                options={[
                  { id: 'activity', label: 'Recent' },
                  { id: 'cost', label: 'Cost' },
                  { id: 'name', label: 'Name' },
                ]}
              />
            </>
          )
        }
      />
      {error && !data && <ErrorNote message={error} onRetry={reload} />}
      {!data && !error && (
        <div className={PLATE_ROWS}>
          <RowsSkeleton rows={4} label="Loading the projects" />
        </div>
      )}
      {data && data.projects.length === 0 && (
        <Reveal className={PLATE_ROWS}>
          <Empty icon={Share2} title="No shared project yet">
            Share a project from AVA: Settings › Sharing, with this server’s address. It shows up here with its board,
            its people and its agents.
          </Empty>
        </Reveal>
      )}
      {data && data.projects.length > 0 && (
        <Reveal className={PLATE_ROWS}>
          <div className={`${GRID} min-h-9 px-4`}>
            <ColumnHead>Project</ColumnHead>
            <ColumnHead className="hidden lg:block">Members</ColumnHead>
            <ColumnHead>Tasks</ColumnHead>
            <ColumnHead className="hidden lg:block">Working</ColumnHead>
            <ColumnHead className="text-right">Cost</ColumnHead>
            <ColumnHead className="hidden text-right lg:block">Last activity</ColumnHead>
          </div>
          {list.map((project) => (
            <ProjectRow key={project.id} project={project} />
          ))}
          {list.length === 0 && <p className="px-4 py-6 text-center text-muted">No project matches “{query}”.</p>}
        </Reveal>
      )}
    </>
  );
}

function ProjectRow({ project }: { project: ProjectSummary }) {
  const done = project.byStatus.done ?? 0;
  const owners = project.members.filter((m) => m.role === 'owner').map((m) => m.login);
  const members = [...owners, ...project.members.filter((m) => m.role !== 'owner').map((m) => m.login)];
  const open = STATUSES.filter((s) => s.id !== 'done').reduce((sum, s) => sum + (project.byStatus[s.id] ?? 0), 0);
  return (
    <Link
      to={paths.project(project.id)}
      className={`${GRID} group min-h-[60px] px-4 py-2.5 transition-colors duration-[120ms] hover:bg-hover`}
    >
      <span className="flex min-w-0 items-center gap-3">
        <ProjectMark id={project.id} name={project.name} size={32} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{project.name}</span>
          {project.repo ? (
            <span className="flex min-w-0 items-center gap-1 text-xs text-faint">
              <GitHubMark className="size-3 shrink-0" />
              <span className="truncate font-mono text-[11px]">{project.repo}</span>
            </span>
          ) : (
            <span className="text-xs text-faint">No repository</span>
          )}
        </span>
      </span>
      <span className="hidden lg:flex">
        <AvatarStack logins={members} max={4} />
      </span>
      <span className="flex min-w-0 flex-col gap-1.5">
        <span className="num flex items-baseline gap-1.5 text-xs">
          <span className="font-medium text-foreground">{open}</span>
          <span className="text-muted">open</span>
          <span className="text-faint">·</span>
          <span className="text-muted">{done} done</span>
        </span>
        <StatusBar byStatus={project.byStatus} className="h-1.5 max-w-[220px]" label={`${project.name}’s tasks`} />
      </span>
      <span className="hidden items-center gap-2 lg:flex">
        {project.working > 0 ? (
          <>
            <LiveDot />
            <span className="num text-[13px]">{project.working}</span>
            <span className="text-xs text-muted">{project.working === 1 ? 'agent' : 'agents'}</span>
          </>
        ) : (
          <span className="text-xs text-faint">—</span>
        )}
      </span>
      <span className="num text-right font-medium">
        {project.cost > 0 ? formatCost(project.cost) : <span className="text-faint">—</span>}
      </span>
      <span className="hidden items-center justify-end gap-1 text-xs text-muted lg:flex">
        <Ago ms={project.lastActivity ?? project.createdAt} />
        <ChevronRight
          className="-mr-1 size-4 text-faint opacity-0 transition-opacity group-hover:opacity-100"
          aria-hidden="true"
        />
      </span>
    </Link>
  );
}
