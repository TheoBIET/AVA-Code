import { describe, expect, it } from 'vitest';

import type { Project, Sprint, Task } from './api';
import {
  addDays,
  averageVelocity,
  closedIn,
  currentSprint,
  daysBetween,
  followingSprint,
  openSprints,
  sprintProblem,
  sprintReport,
  sprintStats,
  sprintTiming,
  velocityOf,
} from './sprints';
import { filterCount, matches, taskFields } from './tasks';

/** Noon of a local day, in milliseconds. */
const at = (day: string) => new Date(`${day}T12:00:00`).getTime();

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: id.toUpperCase(),
  description: '',
  status: 'todo',
  serviceId: null,
  serviceIds: [],
  parentId: null,
  createdAt: 1,
  priority: null,
  version: null,
  due: null,
  pullRequest: null,
  issue: null,
  ...extra,
});

/** Done on `day`, as the board logs it. */
const done = (day: string): Partial<Task> => ({
  status: 'done',
  activity: [{ at: at(day), actor: 'you', action: 'status', from: 'todo', to: 'done' }],
});

const sprint = (id: string, extra: Partial<Sprint> = {}): Sprint => ({
  id,
  name: `Sprint ${id}`,
  start: '2026-12-01',
  end: '2026-12-05',
  goal: '',
  state: 'planned',
  capacity: {},
  ...extra,
});

/** The Rust tests' project (`sprints.rs`): S, M, L and an unsized task, the L shared between you and a bot. */
function project(sprints: Sprint[], tasks?: Task[]): Project {
  return {
    id: 'p',
    name: 'P',
    description: '',
    createdAt: 1,
    services: [],
    website: null,
    icon: null,
    path: null,
    banner: null,
    workspace: null,
    tasks: tasks ?? [
      task('a', { size: 'S', assignees: ['you'], sprintId: '1', ...done('2026-12-02') }),
      task('b', { size: 'M', assignees: ['you'], sprintId: '1' }),
      task('c', { size: 'L', assignees: ['you', 'bot'], sprintId: '1', ...done('2026-12-03') }),
      task('d', { sprintId: '1' }),
      task('e', { size: 'XL' }),
    ],
    sprints: { enabled: true, list: sprints },
  };
}

/** A project's sprint, by id, or its `at`th. */
function sprintIn(p: Project, at: number | string): Sprint {
  const list = p.sprints?.list ?? [];
  const found = typeof at === 'number' ? list[at] : list.find((s) => s.id === at);
  if (!found) throw new Error(`No sprint ${at}`);
  return found;
}

function taskIn(p: Project, at: number): Task {
  const found = p.tasks[at];
  if (!found) throw new Error(`No task ${at}`);
  return found;
}

describe('sprint numbers', () => {
  it('come from sizes, capacity and the days tasks were done', () => {
    const p = project([sprint('1', { state: 'active', committed: 10, capacity: { you: 8, bot: 3 } })]);
    const st = sprintStats(p, sprintIn(p, 0), '2026-12-03');
    expect([st.committed, st.scope, st.completed]).toEqual([10, 10, 7]);
    expect([st.tasks, st.doneTasks, st.unsizedTasks, st.capacity]).toEqual([4, 2, 1, 11]);
    expect(st.members.find((m) => m.id === 'you')).toEqual({ id: 'you', capacity: 8, planned: 7.5, completed: 4.5 });
    expect(st.members.find((m) => m.id === 'bot')).toMatchObject({ planned: 2.5, completed: 2.5 });
    expect(st.burndown.map((d) => d.remaining)).toEqual([10, 8, 3, null, null]);
    expect(st.burndown.map((d) => d.ideal)).toEqual([10, 7.5, 5, 2.5, 0]);
  });

  it('commit what a planned sprint holds until it starts', () => {
    const p = project([sprint('1')]);
    expect(sprintStats(p, sprintIn(p, 0), '2026-12-01').committed).toBe(10);
  });

  it('are kept as they were once a sprint closes', () => {
    const p = project([sprint('1', { state: 'active', committed: 10 }), sprint('2', { start: '2026-12-06' })]);
    const closed = closedIn(p, '1', { to: 'sprint', sprintId: '2' }, '2026-12-05');
    // The unfinished tasks moved on, and say so; the done ones stay.
    expect(closed.tasks.map((t) => t.sprintId)).toEqual(['1', '2', '1', '2', undefined]);
    expect(closed.tasks[1]?.activity?.at(-1)).toMatchObject({ action: 'sprint', from: 'Sprint 1', to: 'Sprint 2' });
    const one = sprintIn(closed, '1');
    expect(one.state).toBe('closed');
    expect(sprintStats(closed, one)).toMatchObject({ committed: 10, completed: 7, tasks: 4 });
    expect(velocityOf(closed)).toEqual([{ sprintId: '1', name: 'Sprint 1', committed: 10, completed: 7 }]);
    expect(() => closedIn(closed, '1', { to: 'none' }, '2026-12-05')).toThrow();
  });

  it('roll unfinished tasks into a new sprint, or out of sprints', () => {
    const p = project([sprint('1', { state: 'active', committed: 10, capacity: { you: 8 } })]);
    const intoNew = closedIn(p, '1', { to: 'new' }, '2026-12-05');
    const made = sprintIn(intoNew, 1);
    expect(made).toMatchObject({ name: 'Sprint 2', start: '2026-12-06', end: '2026-12-10', state: 'planned' });
    expect(made.capacity).toEqual({ you: 8 });
    expect(intoNew.tasks[1]?.sprintId).toBe(made.id);
    const out = closedIn(p, '1', { to: 'none' }, '2026-12-05');
    expect(out.tasks[1]?.sprintId).toBeNull();
  });
});

describe('velocity', () => {
  it('averages the last three closed sprints', () => {
    const closed = (id: string, end: string, completed: number) =>
      sprint(id, { state: 'closed', end, result: { ...sprintStats(project([]), sprint(id), end), completed } });
    const p = project([
      closed('1', '2026-10-01', 10),
      closed('2', '2026-10-15', 20),
      closed('3', '2026-11-01', 30),
      closed('4', '2026-11-15', 40),
      sprint('5', { state: 'active' }),
    ]);
    const velocity = velocityOf(p);
    expect(velocity.map((v) => v.completed)).toEqual([10, 20, 30, 40]);
    expect(averageVelocity(velocity)).toBe(30);
    expect(averageVelocity([])).toBeNull();
  });
});

describe('planning', () => {
  it('suggests the next sprint after the last, as long as it lasts', () => {
    const p = project([sprint('1', { start: '2026-12-01', end: '2026-12-07' })]);
    expect(followingSprint(p, sprintIn(p, 0))).toMatchObject({
      name: 'Sprint 2',
      start: '2026-12-08',
      end: '2026-12-14',
    });
    expect(followingSprint(null, null, '2026-12-16')).toMatchObject({ start: '2026-12-16', end: '2026-12-29' });
  });

  it('checks sprints as the backend does', () => {
    const p = project([sprint('1')]);
    expect(sprintProblem(p, { id: '', name: ' ', start: '2026-12-01', end: '2026-12-02' })).toMatch(/name/);
    expect(sprintProblem(p, { id: '', name: 'X', start: '2026-12-03', end: '2026-12-02' })).toMatch(/on or after/);
    expect(sprintProblem(p, { id: '', name: 'sprint 1', start: '2026-12-03', end: '2026-12-04' })).toMatch(/Another/);
    expect(sprintProblem(p, { id: '1', name: 'Sprint 1', start: '2026-12-03', end: '2026-12-04' })).toBeNull();
  });

  it('lists the open sprints, the one under way first', () => {
    const p = project([
      sprint('1', { state: 'closed' }),
      sprint('2', { start: '2026-12-20' }),
      sprint('3', { start: '2026-12-06', state: 'active' }),
    ]);
    expect(openSprints(p).map((s) => s.id)).toEqual(['3', '2']);
    expect(currentSprint(p)?.id).toBe('3');
  });

  it('says how a sprint stands', () => {
    const s = sprint('1', { start: '2026-12-01', end: '2026-12-05' });
    expect(sprintTiming(s, '2026-11-29')).toBe('Starts in 2 days');
    expect(sprintTiming(s, '2026-12-04')).toBe('1 day left');
    expect(sprintTiming(s, '2026-12-05')).toBe('Last day');
    expect(sprintTiming(s, '2026-12-08')).toBe('Ended 3 days ago');
    expect([addDays('2026-12-31', 1), daysBetween('2026-12-01', '2027-01-01')]).toEqual(['2027-01-01', 31]);
  });
});

describe('the board', () => {
  it('filters by the current sprint, a sprint or none', () => {
    const p = project([sprint('1', { state: 'active' })]);
    const [a, e] = [taskIn(p, 0), taskIn(p, 4)];
    expect(matches(p, a, { sprints: ['current'] })).toBe(true);
    expect(matches(p, e, { sprints: ['current'] })).toBe(false);
    expect(matches(p, e, { sprints: ['none'] })).toBe(true);
    expect(matches(p, a, { sprints: ['2'] })).toBe(false);
    expect(filterCount({ sprints: ['current'] })).toBe(1);
    // No sprint under way: `current` holds no task, not the ones without a sprint.
    const idle = project([sprint('1')]);
    expect(matches(idle, taskIn(idle, 4), { sprints: ['current'] })).toBe(false);
    // Sprints off: the filter is ignored.
    const off = { ...p, sprints: { enabled: false, list: p.sprints?.list ?? [] } };
    expect(matches(off, e, { sprints: ['current'] })).toBe(true);
  });

  it('sends a task’s sprint with its fields', () => {
    expect(taskFields(task('a', { sprintId: '1' })).sprintId).toBe('1');
    expect(taskFields(task('a')).sprintId).toBeNull();
  });

  it('reports nothing for a project that doesn’t use sprints', () => {
    expect(sprintReport({ ...project([]), sprints: undefined })).toBeNull();
    const p = project([sprint('1', { state: 'active', committed: 10 }), sprint('2', { start: '2026-12-06' })]);
    const report = sprintReport(p, '2026-12-03');
    expect(report?.focus?.sprint.id).toBe('1');
    expect(report?.planned.map((s) => s.id)).toEqual(['2']);
  });
});
