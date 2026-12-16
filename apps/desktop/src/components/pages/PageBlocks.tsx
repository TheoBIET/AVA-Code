import { createContext, useContext, useMemo } from 'react';

import type { CheckState, ProfileBlock, Project, RepoProvider } from '@/lib/api';
import { CHECK_DOTS, CHECK_WORDS, usePulls } from '@/lib/ci';
import { changeShort, forgeOfProvider } from '@/lib/forge';
import {
  type Slice,
  PAGE_FIELDS,
  filterSummary,
  foldSlices,
  groupTasks,
  measureOf,
  pageTasks,
  sortForList,
} from '@/lib/pages';
import { missingClones } from '@/lib/repos';
import { formatPoints, isDone, isStarted, keyOf, shownServices, typeOf } from '@/lib/tasks';

import { useAssigneeOf } from '../Assignees';
import { OTHER_FILL, useRoll } from '../home/homeData';
import { PriorityIcon } from '../PriorityIcon';
import type { BlockProps } from '../profile/ProfileBlocks';
import { Title } from '../profile/ProfileKit';
import { ServiceIconView } from '../ServiceIcon';
import { StatusIcon } from '../StatusIcon';
import { TaskTypeIcon } from '../TaskTypeIcon';
import { MetricBlock } from './MetricBlocks';

/** What a page's blocks may do beyond the grid: open a task. Absent in the gallery's previews. */
export const PageContext = createContext<{ onOpenTask: (id: string) => void } | null>(null);

/** The series in their fixed order (the validated set Home's charts use); a sixth group folds into "Other". */
const SERIES = [
  'var(--color-accent)',
  'var(--color-series-2)',
  'var(--color-series-3)',
  'var(--color-series-4)',
  'var(--color-series-5)',
];
const fillOf = (slice: Slice, i: number) => (slice.key === 'other' ? OTHER_FILL : (SERIES[i] ?? OTHER_FILL));

/** A page's block of tasks or services; the project is the page's (`projects[0]`). */
export function PageBlock(props: BlockProps) {
  const project = props.projects[0];
  if (!project) return <p className="grid h-full place-items-center text-xs text-muted">Shows on a project’s page.</p>;
  switch (props.block.kind) {
    case 'taskList':
      return <TaskList block={props.block} project={project} editing={props.editing} />;
    case 'taskChart':
      return <TaskChart block={props.block} project={project} />;
    case 'taskCount':
      return <TaskCount block={props.block} project={project} />;
    case 'services':
      return <Services block={props.block} project={project} />;
    case 'metricSeries':
    case 'metricStat':
    case 'metricGauge':
    case 'metricTable':
      return <MetricBlock block={props.block} project={project} editing={props.editing} />;
    default:
      return null;
  }
}

type Props = { block: ProfileBlock; project: Project };

const unitOf = (value: number, measure: ProfileBlock['measure']) => {
  if (measure === 'points') return 'pts';
  return value === 1 ? 'task' : 'tasks';
};

const columnFill = (value: number, last: boolean) => {
  if (last) return 'bg-accent';
  return value > 0 ? 'bg-foreground/30' : 'bg-hover';
};

const amount = (value: number, measure: ProfileBlock['measure']) =>
  measure === 'points' ? formatPoints(value) : `${value} ${value === 1 ? 'task' : 'tasks'}`;

function TaskList({ block, project, editing }: Props & { editing: boolean }) {
  const page = useContext(PageContext);
  const tasks = useMemo(() => sortForList(pageTasks(project, block.filter)), [project, block.filter]);
  return (
    <div className="flex h-full flex-col">
      <div className="px-4 pt-3.5 pb-1.5">
        <Title aside={<span className="num">{tasks.length}</span>}>{block.title ?? 'Tasks'}</Title>
        <p className="truncate text-xs text-faint">{filterSummary(project, block.filter)}</p>
      </div>
      {tasks.length === 0 ? (
        <p className="grid flex-1 place-items-center px-4 pb-3 text-xs text-muted">No task matches.</p>
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-1.5 [&>*+*]:shadow-[0_-1px_0_var(--color-border)]">
          {tasks.map((task) => (
            <li key={task.id}>
              <button
                type="button"
                disabled={!page || editing}
                onClick={() => page?.onOpenTask(task.id)}
                className="flex h-9 w-full items-center gap-2 px-4 text-left text-[13px] enabled:hover:bg-hover"
              >
                <StatusIcon status={task.status} />
                <span className="num w-14 shrink-0 truncate text-xs text-faint">{keyOf(project, task)}</span>
                <span className="min-w-0 flex-1 truncate">{task.title}</span>
                {typeOf(task) !== 'feature' && <TaskTypeIcon type={typeOf(task)} />}
                <PriorityIcon priority={task.priority} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TaskCount({ block, project }: Props) {
  const value = useMemo(
    () => measureOf(pageTasks(project, block.filter), block.measure),
    [project, block.filter, block.measure],
  );
  const shown = useRoll(value);
  return (
    <div className="flex h-full flex-col justify-between gap-1">
      <Title>{block.title ?? 'Tasks'}</Title>
      <span className="flex items-baseline gap-1.5">
        <span className="num text-[30px] leading-none font-semibold tracking-[-0.025em]">
          {Math.round(value === 0 ? 0 : shown)}
        </span>
        <span className="text-xs text-muted">{unitOf(value, block.measure)}</span>
      </span>
      <span className="truncate text-xs text-faint" title={filterSummary(project, block.filter)}>
        {filterSummary(project, block.filter)}
      </span>
    </div>
  );
}

function TaskChart({ block, project }: Props) {
  const of = useAssigneeOf(project);
  const field = block.field ?? 'status';
  const slices = groupTasks(
    project,
    pageTasks(project, block.filter),
    field,
    block.measure,
    (id) => of(id)?.name ?? id,
    {
      weeks: block.w >= 4 ? 12 : 8,
    },
  );
  const total = slices.reduce((n, s) => n + s.value, 0);
  const by = PAGE_FIELDS.find((f) => f.id === field)?.label ?? field;
  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex min-w-0 flex-col">
        <Title aside={<span className="num">{amount(total, block.measure)}</span>}>{block.title ?? `By ${by}`}</Title>
        <p className="truncate text-xs text-faint">
          {by} · {filterSummary(project, block.filter)}
        </p>
      </div>
      <ChartBody slices={slices} total={total} field={field} block={block} />
    </div>
  );
}

function ChartBody({
  slices,
  total,
  field,
  block,
}: {
  slices: Slice[];
  total: number;
  field: string;
  block: ProfileBlock;
}) {
  if (total === 0) return <p className="grid flex-1 place-items-center text-xs text-muted">No task matches.</p>;
  if (field === 'doneWeek') return <Columns slices={slices} measure={block.measure} />;
  if (block.chart === 'donut') return <Donut slices={foldSlices(slices)} total={total} measure={block.measure} />;
  return <Bars slices={slices.filter((s) => s.value > 0)} measure={block.measure} />;
}

/** Horizontal bars, a group a row, its name and value beside it: the labels stay readable whatever their length. */
function Bars({ slices, measure }: { slices: Slice[]; measure: ProfileBlock['measure'] }) {
  const most = Math.max(...slices.map((s) => s.value), 1);
  return (
    <ul className="flex min-h-0 flex-1 flex-col gap-[2px] overflow-y-auto" aria-label="Bar chart">
      {slices.map((s) => (
        <li
          key={s.key}
          className="grid grid-cols-[minmax(0,7rem)_1fr_auto] items-center gap-2 text-xs"
          title={`${s.label}: ${amount(s.value, measure)}`}
        >
          <span className="truncate text-muted">{s.label}</span>
          <span
            className="h-3.5 rounded-r-[4px] bg-accent"
            style={{ width: `${Math.max(2, (s.value / most) * 100)}%` }}
          />
          <span className="num w-8 text-right text-foreground">{s.value}</span>
        </li>
      ))}
    </ul>
  );
}

/** Weeks as columns, the newest last and in the accent. */
function Columns({ slices, measure }: { slices: Slice[]; measure: ProfileBlock['measure'] }) {
  const most = Math.max(...slices.map((s) => s.value), 1);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1">
      <div
        className="flex min-h-0 flex-1 items-end gap-[2px]"
        role="img"
        aria-label={slices.map((s) => `Week of ${s.label}: ${amount(s.value, measure)}`).join(', ')}
      >
        {slices.map((s, i) => (
          <span
            key={s.key}
            title={`Week of ${s.label}: ${amount(s.value, measure)}`}
            className={`min-w-0 flex-1 rounded-t-[4px] ${columnFill(s.value, i === slices.length - 1)}`}
            style={{ height: `${Math.max(s.value > 0 ? 6 : 3, (s.value / most) * 100)}%` }}
          />
        ))}
      </div>
      <div className="flex justify-between text-[11px] text-faint">
        <span>{slices[0]?.label}</span>
        <span>{slices.at(-1)?.label}</span>
      </div>
    </div>
  );
}

/** A donut with its legend: the five largest groups, the rest as Other; the total in the middle. */
function Donut({ slices, total, measure }: { slices: Slice[]; total: number; measure: ProfileBlock['measure'] }) {
  const r = 15.915; // A circumference of 100: each slice's dash is its share.
  let offset = 25;
  return (
    <div className="flex min-h-0 flex-1 items-center gap-4">
      <svg viewBox="0 0 42 42" className="aspect-square h-full max-h-36 shrink-0" role="img" aria-label="Donut chart">
        {slices.map((s, i) => {
          const share = (s.value / total) * 100;
          // A 2px-like gap between slices, on the surface.
          const dash = Math.max(0, share - (slices.length > 1 ? 1.2 : 0));
          const circle = (
            <circle
              key={s.key}
              cx="21"
              cy="21"
              r={r}
              fill="none"
              stroke={fillOf(s, i)}
              strokeWidth="6"
              strokeDasharray={`${dash} ${100 - dash}`}
              strokeDashoffset={offset}
            >
              <title>{`${s.label}: ${amount(s.value, measure)}`}</title>
            </circle>
          );
          offset -= share;
          return circle;
        })}
        <text x="21" y="23.5" textAnchor="middle" className="num fill-foreground text-[8px] font-semibold">
          {total}
        </text>
      </svg>
      <ul className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
        {slices.map((s, i) => (
          <li key={s.key} className="flex items-center gap-2" title={`${s.label}: ${amount(s.value, measure)}`}>
            <span className="size-2 shrink-0 rounded-full" style={{ background: fillOf(s, i) }} />
            <span className="min-w-0 flex-1 truncate text-muted">{s.label}</span>
            <span className="num text-foreground">{s.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const WORST: CheckState[] = ['failing', 'pending', 'passing', 'skipped', 'none'];

/** The project's services: their repository, open work, and how the checks of their open pull requests stand. */
function Services({ block, project }: Props) {
  const pulls = usePulls();
  const services = shownServices(project.services);
  // Only a folder of several repositories clones them; a single repository's project is its own folder.
  const missing = new Set(missingClones(project).map((s) => s.id));
  const rows = services.map((service) => {
    const tasks = project.tasks.filter((t) => !t.archived && t.serviceIds.includes(service.id));
    const repo = service.repo?.path.toLowerCase();
    const open = repo
      ? pulls.filter((p) => p.pullState === 'open' && p.url.toLowerCase().includes(`/${repo}/pull`))
      : [];
    const state = WORST.find((s) => open.some((p) => p.state === s)) ?? 'none';
    return {
      service,
      open: tasks.filter((t) => !isDone(project, t.status)).length,
      started: tasks.filter((t) => isStarted(project, t.status)).length,
      bugs: tasks.filter((t) => !isDone(project, t.status) && typeOf(t) === 'bug').length,
      pulls: open.length,
      state,
      missing: missing.has(service.id),
    };
  });
  return (
    <div className="flex h-full flex-col">
      <div className="px-4 pt-3.5 pb-1.5">
        <Title aside={<span className="num">{services.length}</span>}>{block.title ?? 'Services'}</Title>
      </div>
      {rows.length === 0 ? (
        <p className="grid flex-1 place-items-center px-4 pb-3 text-xs text-muted">No services yet.</p>
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-1.5 [&>*+*]:shadow-[0_-1px_0_var(--color-border)]">
          {rows.map((row) => (
            <li key={row.service.id} className="flex h-11 items-center gap-2.5 px-4 text-[13px]">
              <ServiceIconView service={row.service} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{row.service.name}</span>
                <span className="truncate text-xs text-faint">
                  {row.service.repo?.path ?? 'No repository'}
                  {row.missing ? ' · not on this Mac' : ''}
                </span>
              </span>
              <span className="num shrink-0 text-xs text-muted">
                {[
                  `${row.open} open`,
                  row.started > 0 ? `${row.started} in progress` : '',
                  row.bugs > 0 ? `${row.bugs} ${row.bugs === 1 ? 'bug' : 'bugs'}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {block.w > 2 && (
                <span className="flex w-36 shrink-0 items-center justify-end gap-1.5 text-xs text-muted">
                  {row.pulls > 0 ? (
                    <>
                      <span className={`size-2 rounded-full ${CHECK_DOTS[row.state]}`} />
                      {row.pulls} {changeShort(forgeOf(row.service))}
                      {row.pulls === 1 ? '' : 's'} · {CHECK_WORDS[row.state].toLowerCase()}
                    </>
                  ) : (
                    <span className="text-faint">No open {changeShort(forgeOf(row.service))}</span>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The forge of a service's repository: its words, PR or MR. */
const forgeOf = (service: { repo: { provider: RepoProvider } | null }) =>
  service.repo ? forgeOfProvider(service.repo.provider) : null;
