import {
  DotsThreeIcon,
  FlagCheckeredIcon,
  PersonSimpleRunIcon,
  PlayIcon,
  PlusIcon,
  UserPlusIcon,
  XIcon,
} from '@getnothing/icons';
import { type MouseEvent, useState } from 'react';

import { type Project, type Sprint, type SprintRollover, type SprintStats, api } from '@/lib/api';
import { optimistic } from '@/lib/optimistic';
import { readOnlyOf, useShared } from '@/lib/shared';
import {
  type VelocityPoint,
  averageVelocity,
  currentSprint,
  followingSprint,
  formatDay,
  formatShare,
  lastSprint,
  openSprints,
  sprintDates,
  sprintStats,
  sprintTiming,
  sprintsOf,
  velocityOf,
} from '@/lib/sprints';
import { formatPoints, isDone } from '@/lib/tasks';

import { type Assignee, AssigneeAvatar, AssigneesProvider, useAssigneeOf, useEveryone } from './Assignees';
import { MarkdownEditor } from './MarkdownEditor';
import { useOverlay } from './Overlay';
import { Meter, PLATE, PLATE_ROWS, ROW, SectionHead } from './Plates';
import { Button, IconButton, Input } from './ui';

/** Runs a change to the sprints; the view follows through `project-changed`. */
function change(call: () => Promise<Project>, error: string): Promise<boolean> {
  return optimistic({ call, error, id: `sprints:${error}` });
}

const STATE_LABEL: Record<Sprint['state'], string> = { planned: 'Planned', active: 'Under way', closed: 'Closed' };

/**
 * A project's Sprint view, when it uses sprints: the sprint in focus (the one under way, else the next planned) with its
 * goal, its numbers in points, its burndown and each member's load against their capacity; the velocity of the closed
 * sprints; every sprint, to open one. Tasks are planned into a sprint from the board, the list and the task.
 */
export function SprintView({ project }: { project: Project }) {
  return (
    <AssigneesProvider project={project}>
      <Sprints project={project} />
    </AssigneesProvider>
  );
}

function Sprints({ project }: { project: Project }) {
  const readOnly = readOnlyOf(project, useShared(project));
  const all = sprintsOf(project);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const focus =
    all.find((s) => s.id === pickedId) ??
    currentSprint(project) ??
    all.find((s) => s.state === 'planned') ??
    all.at(-1);
  const velocity = velocityOf(project);

  // The next sprint after the last, shown once made.
  function newSprint() {
    const before = new Set(all.map((s) => s.id));
    void optimistic({
      call: () => api.saveSprint(project.id, followingSprint(project, lastSprint(project))),
      commit: (saved) => setPickedId(saved.sprints?.list.find((s) => !before.has(s.id))?.id ?? null),
      error: 'Couldn’t add the sprint',
    });
  }

  if (!focus) {
    return (
      <div className="grid flex-1 place-items-center p-8">
        <div className="flex max-w-sm flex-col items-center gap-2 text-center">
          <PersonSimpleRunIcon className="size-6 text-faint" />
          <p className="font-medium">No sprint yet</p>
          <p className="text-[13px] text-muted">
            Plan a sprint, then put tasks in it from the board, the list or a task. Its numbers come from the tasks’
            sizes as points.
          </p>
          {!readOnly && (
            <Button variant="primary" className="mt-2" onClick={newSprint}>
              <PlusIcon />
              Plan the first sprint
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-8 px-8 pt-6 pb-12">
        <SprintHeader
          project={project}
          sprint={focus}
          readOnly={readOnly}
          sprints={all}
          onPick={setPickedId}
          onNew={newSprint}
        />
        <SprintBody project={project} sprint={focus} readOnly={readOnly} velocity={velocity} />
        <section>
          <SectionHead title="Sprints" count={all.length} />
          <div className={PLATE_ROWS}>
            {[...all].reverse().map((s) => {
              const st = sprintStats(project, s);
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-current={s.id === focus.id ? 'true' : undefined}
                  onClick={() => setPickedId(s.id)}
                  className={`${ROW} hover:bg-hover aria-current:bg-active`}
                >
                  <StateDot state={s.state} />
                  <span className="min-w-0 flex-1 truncate font-medium">{s.name}</span>
                  <span className="text-xs text-muted">{STATE_LABEL[s.state]}</span>
                  <span className="num w-32 text-right text-xs text-muted">{sprintDates(s)}</span>
                  <span className="num w-28 text-right text-xs text-muted">
                    {s.state === 'planned' ? formatPoints(st.scope) : `${st.completed} / ${formatPoints(st.committed)}`}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}

function StateDot({ state }: { state: Sprint['state'] }) {
  const colour = { active: 'bg-accent', closed: 'bg-success', planned: 'bg-border-strong' }[state];
  return <span aria-hidden className={`size-2 shrink-0 rounded-full ${colour}`} />;
}

function SprintHeader({
  project,
  sprint,
  sprints,
  readOnly,
  onPick,
  onNew,
}: {
  project: Project;
  sprint: Sprint;
  sprints: Sprint[];
  readOnly: boolean;
  onPick: (id: string) => void;
  onNew: () => void;
}) {
  const { openMenu, confirm } = useOverlay();
  const save = (patch: Partial<Sprint>) =>
    void change(() => api.saveSprint(project.id, { ...sprint, ...patch }), 'Couldn’t change the sprint');
  const running = currentSprint(project);
  const unfinished = project.tasks.filter(
    (t) => !t.archived && t.sprintId === sprint.id && !isDone(project, t.status),
  ).length;

  function closeMenu(event: MouseEvent) {
    const close = (rollover: SprintRollover) =>
      void change(() => api.closeSprint(project.id, sprint.id, rollover), 'Couldn’t close the sprint');
    const n = `${unfinished} unfinished task${unfinished === 1 ? '' : 's'}`;
    openMenu(
      event,
      unfinished === 0
        ? [{ label: `Close ${sprint.name}`, icon: FlagCheckeredIcon, onSelect: () => close({ to: 'none' }) }]
        : [
            ...openSprints(project)
              .filter((s) => s.id !== sprint.id)
              .map((s) => ({
                label: `Close, ${n} to ${s.name}`,
                hint: sprintDates(s),
                onSelect: () => close({ to: 'sprint', sprintId: s.id }),
              })),
            { label: `Close, ${n} to a new sprint`, onSelect: () => close({ to: 'new' }) },
            'separator' as const,
            { label: `Close, ${n} out of sprints`, onSelect: () => close({ to: 'none' }) },
          ],
    );
  }

  async function remove() {
    const n = project.tasks.filter((t) => t.sprintId === sprint.id).length;
    const ok = await confirm({
      title: `Delete ${sprint.name}?`,
      body: n
        ? `Its ${n} task${n === 1 ? '' : 's'} stay on the board, in no sprint.${sprint.state === 'closed' ? ' Its numbers leave the velocity.' : ''}`
        : 'This cannot be undone.',
      confirmLabel: 'Delete the sprint',
      danger: true,
    });
    if (ok) void change(() => api.deleteSprint(project.id, sprint.id), 'Couldn’t delete the sprint');
  }

  return (
    <header className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <StateDot state={sprint.state} />
        <span className="text-xs text-muted">
          {STATE_LABEL[sprint.state]} · {sprintTiming(sprint)}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {sprints.length > 1 && (
            <Button
              variant="ghost"
              onClick={(e) =>
                openMenu(
                  e,
                  [...sprints].reverse().map((s) => ({
                    label: s.name,
                    hint: STATE_LABEL[s.state],
                    checked: s.id === sprint.id,
                    onSelect: () => onPick(s.id),
                  })),
                )
              }
            >
              All sprints
            </Button>
          )}
          {!readOnly && (
            <>
              <Button variant="ghost" onClick={onNew}>
                <PlusIcon />
                New sprint
              </Button>
              {sprint.state === 'planned' && (
                <Button
                  variant="primary"
                  disabled={Boolean(running)}
                  title={running ? `${running.name} is under way: close it first.` : undefined}
                  onClick={() => void change(() => api.startSprint(project.id, sprint.id), 'Couldn’t start the sprint')}
                >
                  <PlayIcon />
                  Start sprint
                </Button>
              )}
              {sprint.state === 'active' && (
                <Button variant="primary" onClick={closeMenu}>
                  <FlagCheckeredIcon />
                  Close sprint
                </Button>
              )}
              <IconButton
                label="More"
                onClick={(e) =>
                  openMenu(e, [
                    ...(sprint.state === 'planned'
                      ? [{ label: 'Close without starting…', onSelect: () => closeMenu(e) }]
                      : []),
                    { label: 'Delete sprint…', danger: true, onSelect: () => void remove() },
                  ])
                }
              >
                <DotsThreeIcon />
              </IconButton>
            </>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        {readOnly ? (
          <h1 className="text-title font-semibold">{sprint.name}</h1>
        ) : (
          <NameField key={`${sprint.id}:${sprint.name}`} name={sprint.name} onSave={(name) => save({ name })} />
        )}
        <div className="flex items-center gap-1.5 text-[13px] text-muted">
          <DateField
            key={`${sprint.id}:${sprint.start}`}
            label="First day"
            value={sprint.start}
            readOnly={readOnly}
            onSave={(start) => save({ start })}
          />
          <span>–</span>
          <DateField
            key={`${sprint.id}:${sprint.end}`}
            label="Last day"
            value={sprint.end}
            readOnly={readOnly}
            onSave={(end) => save({ end })}
          />
        </div>
      </div>
      <div className={`${PLATE} px-3 py-1.5`}>
        <MarkdownEditor
          key={sprint.id}
          label="Sprint goal"
          placeholder="The sprint’s goal: what the team commits to deliver"
          value={sprint.goal}
          readOnly={readOnly}
          onSave={(goal) => {
            if (goal.trim() !== sprint.goal) save({ goal });
          }}
        />
      </div>
    </header>
  );
}

/** The sprint's name as a title you edit in place: saved when it loses focus or on Enter. */
function NameField({ name, onSave }: { name: string; onSave: (name: string) => void }) {
  const [text, setText] = useState(name);
  return (
    <input
      aria-label="Sprint name"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text.trim() && text.trim() !== name) onSave(text.trim());
        else setText(name);
      }}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      className="-mx-1 min-w-0 flex-1 rounded-control bg-transparent px-1 text-title font-semibold outline-none hover:bg-hover focus:bg-hover"
    />
  );
}

function DateField({
  label,
  value,
  readOnly,
  onSave,
}: {
  label: string;
  value: string;
  readOnly: boolean;
  onSave: (day: string) => void;
}) {
  // Saved when it loses focus: a date typed a digit at a time is a valid day at each step (`0002-12-01`).
  const [day, setDay] = useState(value);
  if (readOnly) return <span className="num">{formatDay(value)}</span>;
  return (
    <input
      type="date"
      aria-label={label}
      value={day}
      onChange={(e) => setDay(e.target.value)}
      onBlur={() => {
        if (day && day !== value) onSave(day);
        else setDay(value);
      }}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      className="num h-7 rounded-control bg-transparent px-1.5 text-[13px] text-foreground outline-none hover:bg-hover focus:bg-hover"
    />
  );
}

function SprintBody({
  project,
  sprint,
  readOnly,
  velocity,
}: {
  project: Project;
  sprint: Sprint;
  readOnly: boolean;
  velocity: VelocityPoint[];
}) {
  const st = sprintStats(project, sprint);
  const average = averageVelocity(velocity);
  const share = st.scope ? st.completed / st.scope : 0;
  const planned = st.members.reduce((n, m) => n + m.planned, 0) + st.unassigned;
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile
          label={sprint.state === 'planned' ? 'Planned' : 'Committed'}
          value={formatPoints(st.committed)}
          detail={
            st.scope !== st.committed
              ? `${st.scope > st.committed ? '+' : ''}${st.scope - st.committed} since it started`
              : `${st.tasks} task${st.tasks === 1 ? '' : 's'}${st.unsizedTasks ? `, ${st.unsizedTasks} without a size` : ''}`
          }
        />
        <Tile
          label="Completed"
          value={formatPoints(st.completed)}
          detail={`${Math.round(share * 100)} % of ${st.scope} · ${st.doneTasks} of ${st.tasks} tasks`}
          meter={share}
        />
        <Tile
          label="Capacity"
          value={st.capacity ? formatPoints(st.capacity) : 'Not set'}
          detail={
            st.capacity
              ? `${formatShare(planned)} planned${planned > st.capacity ? `, ${formatShare(planned - st.capacity)} over` : ''}`
              : 'Set each member’s below'
          }
          meter={st.capacity ? planned / st.capacity : undefined}
          warn={st.capacity > 0 && planned > st.capacity}
        />
        <Tile
          label="Velocity"
          value={average === null ? '–' : formatPoints(Math.round(average * 10) / 10)}
          detail={
            average === null
              ? 'Once a sprint closes'
              : `Average of the last ${Math.min(velocity.length, 3)} sprint${velocity.length === 1 ? '' : 's'}`
          }
        />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <section>
          <SectionHead title="Burndown" count={formatPoints(st.scope - st.completed) + ' left'} />
          <div className={`${PLATE} p-4`}>
            <Burndown stats={st} />
          </div>
        </section>
        <section>
          <SectionHead title="Velocity" count={velocity.length ? `${velocity.length} closed` : undefined} />
          <div className={`${PLATE} p-4`}>
            {velocity.length ? (
              <Velocity points={velocity} average={average} />
            ) : (
              <p className="text-[13px] text-muted">
                What each sprint committed to and completed shows here once the first one closes.
              </p>
            )}
          </div>
        </section>
      </div>
      <Capacity project={project} sprint={sprint} stats={st} readOnly={readOnly || sprint.state === 'closed'} />
    </>
  );
}

function Tile({
  label,
  value,
  detail,
  meter,
  warn = false,
}: {
  label: string;
  value: string;
  detail: string;
  meter?: number;
  warn?: boolean;
}) {
  return (
    <div className={`${PLATE} flex flex-col gap-1 p-3.5`}>
      <span className="text-xs text-muted">{label}</span>
      <span className="num text-[20px] leading-7 font-semibold">{value}</span>
      <span className={`truncate text-xs ${warn ? 'text-warning' : 'text-faint'}`} title={detail}>
        {detail}
      </span>
      {meter !== undefined && (
        <div className="mt-1">
          <Meter share={meter} accent={!warn} label={label} />
        </div>
      )}
    </div>
  );
}

const W = 420;
const H = 170;
const PAD = { left: 28, right: 8, top: 10, bottom: 22 };

/** The points left each day against the straight line to none; a day's numbers on hover. */
function Burndown({ stats }: { stats: SprintStats }) {
  const days = stats.burndown;
  if (days.length === 0) return <p className="text-[13px] text-muted">No dates.</p>;
  const top = Math.max(1, stats.committed, stats.scope, ...days.map((d) => d.remaining ?? 0));
  const x = (i: number) => PAD.left + (days.length === 1 ? 0 : (i * (W - PAD.left - PAD.right)) / (days.length - 1));
  const y = (v: number) => PAD.top + (1 - v / top) * (H - PAD.top - PAD.bottom);
  const ideal = days.map((d, i) => `${x(i)},${y(d.ideal)}`).join(' ');
  const actual = days
    .map((d, i) => (d.remaining === null ? null : `${x(i)},${y(d.remaining)}`))
    .filter(Boolean)
    .join(' ');
  const last = days.filter((d) => d.remaining !== null).length - 1;
  const step = Math.max(1, Math.ceil(days.length / 7));
  const slot = (W - PAD.left - PAD.right) / Math.max(1, days.length - 1);
  return (
    <figure className="flex flex-col gap-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Burndown">
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(top * f)}
              y2={y(top * f)}
              className="stroke-border"
              strokeWidth={1}
            />
            <text x={PAD.left - 6} y={y(top * f) + 3} textAnchor="end" className="num fill-faint text-[10px]">
              {Math.round(top * f)}
            </text>
          </g>
        ))}
        <polyline points={ideal} fill="none" className="stroke-faint" strokeWidth={1.5} strokeDasharray="4 4" />
        {actual && (
          <polyline
            points={actual}
            fill="none"
            className="stroke-accent"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {last >= 0 && <circle cx={x(last)} cy={y(days[last]?.remaining ?? 0)} r={4} className="fill-accent" />}
        {days.map((d, i) => (
          <g key={d.day}>
            {i % step === 0 && (
              <text x={x(i)} y={H - 6} textAnchor="middle" className="num fill-faint text-[10px]">
                {formatDay(d.day)}
              </text>
            )}
            <rect x={x(i) - slot / 2} y={0} width={slot} height={H} fill="transparent">
              <title>
                {`${formatDay(d.day)}: ${d.remaining === null ? 'to come' : `${d.remaining} left`}, ideal ${formatShare(d.ideal)}`}
              </title>
            </rect>
          </g>
        ))}
      </svg>
      <figcaption className="flex items-center gap-4 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-0.5 w-3 rounded-full bg-accent" /> Points left
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-0 w-3 border-t border-dashed border-faint" /> Ideal
        </span>
      </figcaption>
    </figure>
  );
}

/** Each member's share of the sprint's points against the capacity set for them. */
function Capacity({
  project,
  sprint,
  stats,
  readOnly,
}: {
  project: Project;
  sprint: Sprint;
  stats: SprintStats;
  readOnly: boolean;
}) {
  const { openMenu } = useOverlay();
  const of = useAssigneeOf(project);
  const everyone = useEveryone(project);
  const setCapacity = (id: string, points: number | null) => {
    const capacity = { ...sprint.capacity };
    if (points === null) delete capacity[id];
    else capacity[id] = points;
    void change(() => api.saveSprint(project.id, { ...sprint, capacity }), 'Couldn’t change the capacity');
  };
  const listed = new Set(stats.members.map((m) => m.id));
  const others = everyone.filter((a) => !listed.has(a.id));
  return (
    <section>
      <SectionHead title="Capacity" count={stats.capacity ? formatPoints(stats.capacity) : undefined}>
        {!readOnly && others.length > 0 && (
          <IconButton
            label="Set a member’s capacity"
            size="sm"
            onClick={(e) =>
              openMenu(
                e,
                others.map((a) => ({
                  label: a.name,
                  mark: <AssigneeAvatar assignee={a} size={16} />,
                  onSelect: () => setCapacity(a.id, 5),
                })),
              )
            }
          >
            <UserPlusIcon />
          </IconButton>
        )}
      </SectionHead>
      <div className={PLATE_ROWS}>
        {stats.members.length === 0 && (
          <p className="px-3.5 py-3 text-[13px] text-muted">
            No one has tasks in it yet. Set what each member can take on, in points.
          </p>
        )}
        {stats.members.map((m) => {
          const who: Assignee = of(m.id) ?? { id: m.id, name: 'Someone', kind: 'person', avatarUrl: null, bot: null };
          const over = m.capacity !== null && m.planned > m.capacity;
          return (
            <div key={m.id} className={`${ROW} flex-wrap`}>
              <AssigneeAvatar assignee={who} size={20} />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{who.name}</span>
                  <span className={`num text-xs ${over ? 'text-warning' : 'text-muted'}`}>
                    {formatShare(m.planned)}
                    {m.capacity !== null ? ` / ${m.capacity}` : ''} pts
                    {m.completed > 0 ? ` · ${formatShare(m.completed)} done` : ''}
                  </span>
                </div>
                {m.capacity !== null && (
                  <Meter share={m.capacity ? m.planned / m.capacity : 1} accent={!over} label={`${who.name}’s load`} />
                )}
              </div>
              {!readOnly && (
                <CapacityInput
                  key={`${sprint.id}:${m.id}:${m.capacity ?? ''}`}
                  name={who.name}
                  value={m.capacity}
                  onSave={(points) => setCapacity(m.id, points)}
                />
              )}
            </div>
          );
        })}
        {stats.unassigned > 0 && (
          <div className={ROW}>
            <span className="size-5 shrink-0" />
            <span className="flex-1 text-muted">No one</span>
            <span className="num text-xs text-muted">{formatShare(stats.unassigned)} pts</span>
          </div>
        )}
      </div>
    </section>
  );
}

function CapacityInput({
  name,
  value,
  onSave,
}: {
  name: string;
  value: number | null;
  onSave: (points: number | null) => void;
}) {
  const [text, setText] = useState(value === null ? '' : String(value));
  const commit = () => {
    const n = text.trim() === '' ? null : Math.max(0, Math.min(1000, Math.round(Number(text))));
    if (n !== null && Number.isNaN(n)) return setText(value === null ? '' : String(value));
    if (n !== value) onSave(n === 0 ? null : n);
  };
  return (
    <div className="flex items-center gap-0.5">
      <Input
        type="number"
        min={0}
        max={1000}
        aria-label={`${name}’s capacity in points`}
        placeholder="–"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className="num h-7 w-14 text-right"
      />
      {value !== null && (
        <IconButton label={`Clear ${name}’s capacity`} size="sm" onClick={() => onSave(null)}>
          <XIcon />
        </IconButton>
      )}
    </div>
  );
}

/** What each closed sprint committed to and completed, and the average of the last three. */
function Velocity({ points, average }: { points: VelocityPoint[]; average: number | null }) {
  const shown = points.slice(-10);
  const top = Math.max(1, ...shown.flatMap((p) => [p.committed, p.completed]));
  const height = H;
  const band = (W - PAD.left - PAD.right) / shown.length;
  const bar = Math.min(18, band / 3);
  const y = (v: number) => PAD.top + (1 - v / top) * (height - PAD.top - PAD.bottom);
  const base = y(0);
  return (
    <figure className="flex flex-col gap-2">
      <svg viewBox={`0 0 ${W} ${height}`} className="h-auto w-full" role="img" aria-label="Velocity">
        <line x1={PAD.left} x2={W - PAD.right} y1={base} y2={base} className="stroke-border" strokeWidth={1} />
        {shown.map((p, i) => {
          const cx = PAD.left + band * i + band / 2;
          return (
            <g key={p.sprintId}>
              <rect
                x={cx - bar - 1}
                y={y(p.committed)}
                width={bar}
                height={Math.max(0, base - y(p.committed))}
                rx={3}
                className="fill-border-strong"
              />
              <rect
                x={cx + 1}
                y={y(p.completed)}
                width={bar}
                height={Math.max(0, base - y(p.completed))}
                rx={3}
                className="fill-accent"
              />
              <text x={cx} y={height - 6} textAnchor="middle" className="fill-faint text-[10px]">
                {p.name}
              </text>
              <rect x={cx - band / 2} y={0} width={band} height={height} fill="transparent">
                <title>{`${p.name}: ${p.completed} of ${p.committed} points completed`}</title>
              </rect>
            </g>
          );
        })}
        {average !== null && (
          <g>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(average)}
              y2={y(average)}
              className="stroke-faint"
              strokeWidth={1}
              strokeDasharray="4 4"
            />
            <text x={PAD.left - 6} y={y(average) + 3} textAnchor="end" className="num fill-faint text-[10px]">
              {Math.round(average)}
            </text>
          </g>
        )}
      </svg>
      <figcaption className="flex items-center gap-4 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-[2px] bg-border-strong" /> Committed
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-[2px] bg-accent" /> Completed
        </span>
        {average !== null && (
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="h-0 w-3 border-t border-dashed border-faint" /> Average
          </span>
        )}
      </figcaption>
    </figure>
  );
}
