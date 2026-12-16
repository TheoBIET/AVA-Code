import {
  AgentMark,
  GitHubMark,
  PLATE_ROWS,
  PriorityIcon,
  Reveal,
  Roll,
  Skeleton,
  StatusIcon,
  statusColor,
  TaskTypeIcon,
  type ColumnCategory,
  type TaskStatus,
} from '@ava/ui';
import { ArrowLeft, Bot, CircleCheck, CircleDollarSign, FolderX, Inbox, ListTodo, Radio, UserPlus } from 'lucide-react';
import { useMemo, useState } from 'react';

import { api, type BoardColumn, type BoardTask, type Claim, type ProjectDetail, type Role } from '../api';
import { formatCost, formatDate, lastDays, STATUSES } from '../format';
import { useData } from '../live';
import { ActivityFeed, agentKind } from '../parts/Activity';
import { CostChart, costDays } from '../parts/CostChart';
import {
  Ago,
  Avatar,
  AvatarStack,
  Badge,
  Empty,
  ErrorNote,
  Kpi,
  KpiSkeleton,
  LiveDot,
  PageHeader,
  Plate,
  ProjectMark,
  RowsSkeleton,
  Segmented,
  type Tone,
} from '../parts/kit';
import { WorkingList } from '../parts/Working';
import { href, Link, paths } from '../router';

/** The board read from the top: what moves first, what waits, then what is done. */
const ORDER: TaskStatus[] = [
  'inProgress',
  'inTesting',
  'inReview',
  'waitingForMerge',
  'todo',
  'draft',
  'backlog',
  'done',
];

/** A board with columns of its own, read the same way: by what each column means, then in the board's order. */
const CATEGORY_ORDER: ColumnCategory[] = ['started', 'review', 'todo', 'backlog', 'done'];

/** The groups of the read-only board: the default order, or the project's own columns by kind. */
function boardGroups(
  workflow: BoardColumn[] | undefined,
): { status: TaskStatus; label: string; column?: BoardColumn }[] {
  if (!workflow?.length) {
    return ORDER.map((status) => ({ status, label: STATUSES.find((s) => s.id === status)?.label ?? status }));
  }
  return CATEGORY_ORDER.flatMap((category) =>
    workflow.filter((c) => c.category === category).map((c) => ({ status: c.id, label: c.name, column: c })),
  );
}

const ROLE_TONE: Record<Role, Tone> = { owner: 'accent', member: 'neutral', viewer: 'neutral' };
const ROLE_NAME: Record<Role, string> = { owner: 'Owner', member: 'Member', viewer: 'Viewer' };

/** One shared project: its board as a read-only list, who is on it, its agents at work, its activity and its cost. */
export function Project({ id }: { id: string }) {
  const { data, error, reload } = useData(`project:${id}`, () => api.project(id));

  if (error && !data) {
    return (
      <>
        <BackLink />
        {/not found|no shared project/i.test(error) ? (
          <Plate>
            <Empty
              icon={FolderX}
              title="This project is not on the server"
              action={
                <Link to={paths.projects} className="text-xs font-medium text-accent-text hover:underline">
                  See every project
                </Link>
              }
            >
              It may have been deleted, or the link is wrong.
            </Empty>
          </Plate>
        ) : (
          <ErrorNote message={error} onRetry={reload} />
        )}
      </>
    );
  }
  if (!data) return <ProjectSkeleton />;
  return <ProjectBody data={data} />;
}

function BackLink() {
  return (
    <Link
      to={paths.projects}
      className="mb-3 -ml-1.5 inline-flex items-center gap-1 rounded-control px-1.5 py-0.5 text-xs font-medium text-muted hover:bg-hover hover:text-foreground"
    >
      <ArrowLeft className="size-3.5" aria-hidden="true" />
      Projects
    </Link>
  );
}

function ProjectSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading the project">
      <BackLink />
      <div className="flex items-center gap-3.5 pb-6">
        <Skeleton className="size-11 rounded-xl" />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-3 w-56 opacity-70" />
        </div>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(176px,1fr))] gap-3">
        {Array.from({ length: 4 }, (_, i) => (
          <KpiSkeleton key={i} />
        ))}
      </div>
      <div className={`${PLATE_ROWS} mt-4`}>
        <RowsSkeleton rows={6} label="Loading the board" />
      </div>
    </div>
  );
}

function ProjectBody({ data }: { data: ProjectDetail }) {
  const { project } = data;
  // Done is the done columns of the board's own workflow, when it has one.
  const doneIds = data.workflow?.length
    ? data.workflow.filter((c) => c.category === 'done').map((c) => c.id)
    : ['done'];
  const counts = Object.entries(data.byStatus);
  const done = counts.reduce((sum, [id, n]) => sum + (doneIds.includes(id) ? (n ?? 0) : 0), 0);
  const open = counts.reduce((sum, [id, n]) => sum + (doneIds.includes(id) ? 0 : (n ?? 0)), 0);
  const range = useMemo(() => lastDays(90), []);
  const days = useMemo(() => costDays(range, data.usage), [range, data.usage]);
  const cost90 = days.reduce((sum, d) => sum + d.claude + d.codex + d.other, 0);
  const cost30 = days.slice(-30).reduce((sum, d) => sum + d.claude + d.codex + d.other, 0);
  const [span, setSpan] = useState<'30' | '90'>('30');

  return (
    <>
      <BackLink />
      <PageHeader
        leading={<ProjectMark id={project.id} name={project.name} size={44} />}
        title={project.name}
        subtitle={
          <span className="flex items-center gap-2">
            {project.repo && (
              <a
                href={`https://github.com/${project.repo}`}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1.5 font-mono text-xs hover:text-foreground hover:underline"
              >
                <GitHubMark className="size-3.5" />
                {project.repo}
              </a>
            )}
            {project.repo && <span className="text-faint">·</span>}
            <span className="text-xs">Shared {formatDate(project.createdAt)}</span>
          </span>
        }
        actions={
          <>
            <AvatarStack logins={data.members.map((m) => m.login)} max={5} size={24} />
            <Link
              to={href(paths.costs, { project: project.id })}
              className="inline-flex h-7 press items-center gap-1.5 rounded-control bg-raised px-2.5 text-[13px] font-medium shadow-[inset_0_0_0_1px_var(--color-border-strong),0_1px_2px_var(--ava-sel-drop)] hover:bg-raised-hover"
            >
              <CircleDollarSign className="size-4 text-faint" aria-hidden="true" />
              Costs
            </Link>
          </>
        }
      />

      <div className="flex flex-col gap-4">
        <Reveal className="grid grid-cols-[repeat(auto-fit,minmax(176px,1fr))] gap-3">
          <Kpi
            icon={ListTodo}
            label="Open tasks"
            value={<Roll value={open} />}
            detail={`${data.tasks.length} on the board`}
          />
          <Kpi
            icon={CircleCheck}
            label="Done"
            value={<Roll value={done} />}
            detail={
              data.tasks.length > 0 ? `${Math.round((done / data.tasks.length) * 100)}% of the board` : 'No task yet'
            }
          />
          <Kpi
            icon={Bot}
            label="Agents working"
            value={<Roll value={data.working.length} />}
            detail={data.working.length > 0 ? 'holding a task now' : 'all quiet'}
            live={data.working.length > 0}
          />
          <Kpi
            icon={CircleDollarSign}
            label="Cost, 90 days"
            value={formatCost(cost90)}
            detail={`${formatCost(cost30)} in the last 30 days`}
          />
        </Reveal>

        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="flex min-w-0 flex-col gap-4">
            <Reveal order={1}>
              <Board tasks={data.tasks} workflow={data.workflow} claims={data.working} />
            </Reveal>
            <Reveal order={2}>
              <Plate
                title="Estimated cost per day"
                actions={
                  <Segmented
                    label="Period"
                    value={span}
                    onChange={setSpan}
                    options={[
                      { id: '30', label: '30 days' },
                      { id: '90', label: '90 days' },
                    ]}
                  />
                }
              >
                {cost90 > 0 ? (
                  <CostChart days={span === '30' ? days.slice(-30) : days} height={200} />
                ) : (
                  <Empty icon={CircleDollarSign} title="No usage reported" compact>
                    AVA reports its agents’ usage in shared projects every hour, when the server collects it.
                  </Empty>
                )}
              </Plate>
            </Reveal>
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            <Reveal order={1}>
              <Plate
                title={
                  <span className="flex items-center gap-2">Working now {data.working.length > 0 && <LiveDot />}</span>
                }
                count={data.working.length || undefined}
                flush
              >
                <WorkingList claims={data.working} showProject={false} />
              </Plate>
            </Reveal>
            <Reveal order={2}>
              <Plate title="Members" count={data.members.length} flush>
                <ul className="flex flex-col">
                  {sortMembers(data.members).map((member) => (
                    <li
                      key={member.login}
                      className="flex min-h-11 items-center gap-3 px-4 py-2 [&+&]:shadow-[0_-1px_0_var(--color-border)]"
                    >
                      <Avatar login={member.login} size={26} />
                      <span className="min-w-0 flex-1 truncate font-medium">{member.login}</span>
                      <Badge tone={ROLE_TONE[member.role]}>{ROLE_NAME[member.role]}</Badge>
                    </li>
                  ))}
                </ul>
              </Plate>
            </Reveal>
            {data.requests.length > 0 && (
              <Reveal order={3}>
                <Plate
                  title={
                    <span className="flex items-center gap-2">
                      <UserPlus className="size-4 text-warning" aria-hidden="true" />
                      Asking to join
                    </span>
                  }
                  count={data.requests.length}
                  flush
                >
                  <ul className="flex flex-col">
                    {data.requests.map((request) => (
                      <li
                        key={request.login}
                        className="flex min-h-11 items-center gap-3 px-4 py-2 [&+&]:shadow-[0_-1px_0_var(--color-border)]"
                      >
                        <Avatar login={request.login} size={26} />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate font-medium">{request.login}</span>
                          <Ago ms={request.at} className="text-xs text-faint" />
                        </span>
                        {request.canPush ? (
                          <Badge tone="success">Can push</Badge>
                        ) : (
                          <Badge tone="warning">Can’t push</Badge>
                        )}
                      </li>
                    ))}
                  </ul>
                  <p className="px-4 pt-1 pb-3 text-[11px] leading-4 text-faint">
                    The project’s owners approve or decline from AVA.
                  </p>
                </Plate>
              </Reveal>
            )}
            <Reveal order={4}>
              <Plate
                title={
                  <span className="flex items-center gap-2">
                    <Radio className="size-4 text-faint" aria-hidden="true" />
                    Activity
                  </span>
                }
                actions={
                  <Link
                    to={href(paths.activity, { project: project.id })}
                    className="rounded-control px-2 py-1 text-xs font-medium text-muted hover:bg-hover hover:text-foreground"
                  >
                    All ›
                  </Link>
                }
                flush
              >
                {data.activity.length === 0 ? (
                  <Empty icon={Radio} title="Nothing yet" compact />
                ) : (
                  <ActivityFeed items={data.activity.slice(0, 14)} showProject={false} />
                )}
              </Plate>
            </Reveal>
          </div>
        </div>
      </div>
    </>
  );
}

function sortMembers<T extends { login: string; role: Role }>(members: T[]): T[] {
  const rank: Record<Role, number> = { owner: 0, member: 1, viewer: 2 };
  return [...members].sort((a, b) => rank[a.role] - rank[b.role] || a.login.localeCompare(b.login));
}

/** The board, read-only, a group per status; done folds past a few. */
function Board({
  tasks,
  workflow,
  claims,
}: {
  tasks: BoardTask[];
  workflow: BoardColumn[] | undefined;
  claims: Claim[];
}) {
  const [allDone, setAllDone] = useState(false);
  const known = boardGroups(workflow);
  // A status no column has (a column removed since): a group of its own, at the end.
  const lost = [...new Set(tasks.map((t) => t.status ?? 'backlog'))]
    .filter((status) => !known.some((g) => g.status === status))
    .map((status) => ({ status, label: status, column: undefined }));
  const groups = [...known, ...lost]
    .map((group) => ({
      ...group,
      tasks: tasks
        .filter((t) => (t.status ?? 'backlog') === group.status)
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)),
    }))
    .filter((g) => g.tasks.length > 0);

  if (tasks.length === 0) {
    return (
      <Plate title="Board">
        <Empty icon={Inbox} title="The board is empty" compact>
          Tasks made in AVA on this shared project show up here.
        </Empty>
      </Plate>
    );
  }

  return (
    <Plate
      title="Board"
      count={tasks.length}
      actions={<span className="text-xs text-faint">Read-only · edit in AVA</span>}
      flush
    >
      {groups.map((group) => {
        const folded =
          (group.column ? group.column.category === 'done' : group.status === 'done') &&
          !allDone &&
          group.tasks.length > 5;
        const shown = folded ? group.tasks.slice(0, 5) : group.tasks;
        return (
          <section key={group.status} className="flex flex-col">
            <h3 className="flex h-9 items-center gap-2 bg-plate-2 px-4 text-xs font-medium shadow-[0_-1px_0_var(--color-border),0_1px_0_var(--color-border)]">
              <StatusIcon
                status={group.status}
                category={group.column?.category}
                className={statusColor(group.status, group.column?.colour, group.column?.category)}
              />
              {group.label}
              <span className="num text-faint">{group.tasks.length}</span>
            </h3>
            <ul className="flex flex-col">
              {shown.map((task) => (
                <TaskRow key={task.id} task={task} claim={claims.find((c) => c.task === task.id)} />
              ))}
            </ul>
            {folded && (
              <button
                type="button"
                onClick={() => setAllDone(true)}
                className="h-9 px-4 text-left text-xs font-medium text-muted hover:bg-hover hover:text-foreground"
              >
                Show {group.tasks.length - 5} more done
              </button>
            )}
          </section>
        );
      })}
    </Plate>
  );
}

function TaskRow({ task, claim }: { task: BoardTask; claim: Claim | undefined }) {
  const kind = agentKind(claim?.agent);
  return (
    <li className="flex min-h-11 items-center gap-3 px-4 py-2 transition-colors duration-[120ms] hover:bg-hover/60 [&+&]:shadow-[0_-1px_0_var(--color-border)]">
      <span title={task.priority ? `${task.priority} priority` : 'No priority'} className="text-muted">
        <PriorityIcon priority={task.priority} />
      </span>
      {task.number !== null && (
        <span className="num w-8 shrink-0 font-mono text-[11px] text-faint">#{task.number}</span>
      )}
      <TaskTypeIcon type={task.type ?? 'feature'} />
      <span className="min-w-0 flex-1 truncate">{task.title ?? 'Untitled'}</span>
      {claim && (
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted">
          {kind && <AgentMark kind={kind} state="working" size={18} title={`${claim.login}’s agent is on it`} />}
          <span className="hidden sm:inline">on it</span>
        </span>
      )}
      {task.assignees && task.assignees.length > 0 && <AvatarStack logins={task.assignees} max={3} size={18} />}
      <Ago ms={task.updatedAt} className="hidden w-16 shrink-0 text-right text-xs text-faint md:block" />
    </li>
  );
}
