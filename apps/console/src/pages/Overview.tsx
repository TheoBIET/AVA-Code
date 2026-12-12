import { Reveal, Roll, Skeleton, type TaskStatus } from '@ava/ui';
import { Bot, CircleDollarSign, FolderKanban, ListTodo, Radio, Share2, Users } from 'lucide-react';

import { api, type CostEntry, type Overview as OverviewData } from '../api';
import { formatCost, formatTokens, STATUSES } from '../format';
import { useData } from '../live';
import { ActivityRow } from '../parts/Activity';
import { CostChart, ShareBar, Sparkline } from '../parts/CostChart';
import {
  Avatar,
  Empty,
  ErrorNote,
  Kpi,
  KpiSkeleton,
  LiveDot,
  PageHeader,
  Plate,
  ProjectMark,
  RowsSkeleton,
  StatusBar,
  StatusSwatch,
} from '../parts/kit';
import { WorkingList } from '../parts/Working';
import { href, Link, paths } from '../router';

const IN_FLIGHT: TaskStatus[] = ['inProgress', 'inTesting', 'inReview', 'waitingForMerge'];

/** The server at a glance: what is shared, who works, what the agents cost, and what just happened. */
export function Overview() {
  const { data, error, reload } = useData('overview', api.overview);

  return (
    <>
      <PageHeader
        title="Overview"
        subtitle="Every shared project on this server, the people and agents on them, and what the agents cost."
        actions={
          data && (
            <span className="flex items-center gap-2 text-xs text-muted">
              <LiveDot on={data.counts.working > 0} />
              {data.counts.working === 0
                ? 'No agent working'
                : `${data.counts.working} agent${data.counts.working === 1 ? '' : 's'} working`}
            </span>
          )
        }
      />
      {error && !data && <ErrorNote message={error} onRetry={reload} />}
      {!data && !error && <OverviewSkeleton />}
      {data && <OverviewBody data={data} />}
    </>
  );
}

function OverviewSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading the overview">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(176px,1fr))] gap-3">
        {Array.from({ length: 5 }, (_, i) => (
          <KpiSkeleton key={i} />
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <Plate title="Estimated cost per day" className="xl:col-span-2">
          <div className="flex h-[220px] items-end gap-[3px] pl-12">
            {Array.from({ length: 30 }, (_, i) => (
              <Skeleton key={i} className="flex-1 rounded-b-none" style={{ height: `${30 + ((i * 37) % 60)}%` }} />
            ))}
          </div>
        </Plate>
        <Plate title="Working now" flush>
          <RowsSkeleton rows={4} label="Loading who works" />
        </Plate>
      </div>
    </div>
  );
}

function OverviewBody({ data }: { data: OverviewData }) {
  const { counts, costs } = data;
  const open = STATUSES.filter((s) => s.id !== 'done').reduce((sum, s) => sum + (data.tasks[s.id] ?? 0), 0);
  const inFlight = IN_FLIGHT.reduce((sum, id) => sum + (data.tasks[id] ?? 0), 0);
  const days = costs.byDay.map((d) => ({
    day: d.day,
    claude: d.claude,
    codex: d.codex,
    other: Math.max(0, d.cost - d.claude - d.codex),
  }));

  if (counts.projects === 0) {
    return (
      <Reveal>
        <Plate>
          <Empty icon={Share2} title="No shared project yet">
            Share a project from AVA: Settings › Sharing, with this server’s address. Its board, its people and its
            agents show up here as soon as it is shared.
          </Empty>
        </Plate>
      </Reveal>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Reveal className="grid grid-cols-[repeat(auto-fit,minmax(176px,1fr))] gap-3">
        <Link to={paths.projects} className="plate-lift block rounded-plate">
          <Kpi
            icon={FolderKanban}
            label="Shared projects"
            value={<Roll value={counts.projects} />}
            detail="on this server"
          />
        </Link>
        <Link to={paths.people} className="plate-lift block rounded-plate">
          <Kpi
            icon={Users}
            label="People"
            value={<Roll value={counts.people} />}
            detail={`${counts.admins} admin${counts.admins === 1 ? '' : 's'} · ${counts.allowed} on the allowlist`}
          />
        </Link>
        <Kpi icon={ListTodo} label="Open tasks" value={<Roll value={open} />} detail={`${inFlight} in flight`} />
        <Kpi
          icon={Bot}
          label="Agents working now"
          value={<Roll value={counts.working} />}
          detail={counts.working > 0 ? 'holding a task' : 'all quiet'}
          live={counts.working > 0}
        />
        <Link to={paths.costs} className="plate-lift block rounded-plate">
          <Kpi
            icon={CircleDollarSign}
            label={`Cost, ${costs.days} days`}
            value={costs.collects || costs.total > 0 ? formatCost(costs.total) : '—'}
            detail={
              costs.collects
                ? `${formatCost(costs.today)} today · ${formatTokens(costs.tokens)} tokens`
                : 'Collection is off'
            }
          >
            {costs.total > 0 && <Sparkline values={costs.byDay.map((d) => d.cost)} />}
          </Kpi>
        </Link>
      </Reveal>

      <div className="grid gap-4 xl:grid-cols-3">
        <Reveal order={1} className="min-w-0 xl:col-span-2">
          <Plate
            title="Estimated cost per day"
            count={`${costs.days} days`}
            actions={
              <Link
                to={paths.costs}
                className="rounded-control px-2 py-1 text-xs font-medium text-muted hover:bg-hover hover:text-foreground"
              >
                Costs ›
              </Link>
            }
            className="h-full"
          >
            {costs.collects || costs.total > 0 ? (
              <CostChart days={days} />
            ) : (
              <Empty icon={CircleDollarSign} title="Usage collection is off" compact>
                Turn it on in{' '}
                <Link to={paths.settings} className="text-accent-text hover:underline">
                  Settings
                </Link>{' '}
                to see what the agents cost.
              </Empty>
            )}
          </Plate>
        </Reveal>
        <Reveal order={2} className="min-w-0">
          <Plate
            title={<span className="flex items-center gap-2">Working now {counts.working > 0 && <LiveDot />}</span>}
            count={counts.working || undefined}
            flush
            className="h-full"
          >
            <WorkingList claims={data.working} />
          </Plate>
        </Reveal>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Reveal order={1} className="min-w-0 xl:col-span-2">
          <Plate
            title={
              <span className="flex items-center gap-2">
                <Radio className="size-4 text-faint" aria-hidden="true" />
                Activity
              </span>
            }
            actions={
              <Link
                to={paths.activity}
                className="rounded-control px-2 py-1 text-xs font-medium text-muted hover:bg-hover hover:text-foreground"
              >
                All activity ›
              </Link>
            }
            flush
            className="h-full"
          >
            {data.activity.length === 0 ? (
              <Empty icon={Radio} title="Nothing yet" compact>
                What people and their agents do on the boards shows up here as it happens.
              </Empty>
            ) : (
              <ul className="flex flex-col py-1">
                {data.activity.map((item, i) => (
                  <ActivityRow key={`${item.at}-${i}`} item={item} />
                ))}
              </ul>
            )}
          </Plate>
        </Reveal>

        <div className="grid min-w-0 content-start gap-4 md:grid-cols-2 xl:grid-cols-1">
          <Reveal order={2} className="md:col-span-2 xl:col-span-1">
            <TasksPlate tasks={data.tasks} />
          </Reveal>
          <Reveal order={3}>
            <TopPlate
              title="Top projects"
              entries={costs.projects}
              render={(entry) => (
                <Link
                  to={paths.project(entry.key)}
                  className="flex min-w-0 items-center gap-2.5 hover:text-accent-text"
                >
                  <ProjectMark id={entry.key} name={entry.label ?? '?'} size={22} />
                  <span className="truncate font-medium">{entry.label ?? 'Deleted project'}</span>
                </Link>
              )}
              costsLink={(entry) => href(paths.costs, { project: entry.key })}
            />
          </Reveal>
          <Reveal order={4}>
            <TopPlate
              title="Top people"
              entries={costs.people}
              render={(entry) => (
                <span className="flex min-w-0 items-center gap-2.5">
                  <Avatar login={entry.key} size={22} />
                  <span className="truncate font-medium">{entry.key}</span>
                </span>
              )}
              costsLink={(entry) => href(paths.costs, { login: entry.key })}
            />
          </Reveal>
        </div>
      </div>
    </div>
  );
}

function TasksPlate({ tasks }: { tasks: OverviewData['tasks'] }) {
  const total = STATUSES.reduce((sum, s) => sum + (tasks[s.id] ?? 0), 0);
  return (
    <Plate title="Tasks by status" count={total}>
      <div className="flex flex-col gap-3.5 pt-1">
        <StatusBar byStatus={tasks} className="h-2" />
        <ul className="grid grid-cols-2 gap-x-4 gap-y-1.5">
          {STATUSES.filter((s) => (tasks[s.id] ?? 0) > 0).map((s) => (
            <li key={s.id} className="flex items-center gap-2 text-xs">
              <StatusSwatch status={s.id} />
              <span className="truncate text-muted">{s.label}</span>
              <span className="num ml-auto font-medium">{tasks[s.id]}</span>
            </li>
          ))}
        </ul>
      </div>
    </Plate>
  );
}

function TopPlate({
  title,
  entries,
  render,
  costsLink,
}: {
  title: string;
  entries: CostEntry[];
  render: (entry: CostEntry) => React.ReactNode;
  costsLink: (entry: CostEntry) => string;
}) {
  const top = entries[0]?.cost ?? 0;
  return (
    <Plate title={title} count="30 days">
      {entries.length === 0 || top === 0 ? (
        <p className="py-2 text-xs text-muted">No usage reported yet.</p>
      ) : (
        <ul className="flex flex-col gap-3 pt-1">
          {entries.map((entry) => (
            <li key={entry.key} className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2 text-[13px]">
                <span className="min-w-0 flex-1">{render(entry)}</span>
                <Link to={costsLink(entry)} className="num text-muted hover:text-foreground">
                  {formatCost(entry.cost)}
                </Link>
              </div>
              <ShareBar share={entry.cost / top} />
            </li>
          ))}
        </ul>
      )}
    </Plate>
  );
}
