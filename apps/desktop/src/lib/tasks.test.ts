import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Project, Service, Task, WorkflowColumn } from './api';
import {
  assigneesOf,
  categoryOf,
  checklist,
  columnId,
  columnOf,
  columnsOf,
  firstOf,
  isDone,
  isStarted,
  ownColumn,
  shownColumns,
  startColumn,
  dueLabel,
  filterCount,
  formatDuration,
  formatPoints,
  matches,
  pointsTotal,
  pullsOfTask,
  shownServices,
  sizeOf,
  staffed,
  versionsOf,
  wipLimit,
  workProgress,
} from './tasks';

function task(fields: Partial<Task> & { id: string }): Task {
  return {
    title: fields.id,
    description: '',
    status: 'todo',
    serviceId: null,
    serviceIds: [],
    parentId: null,
    createdAt: 0,
    priority: null,
    pullRequest: null,
    issue: null,
    version: null,
    due: null,
    ...fields,
  };
}

function service(id: string, parentId: string | null = null): Service {
  return {
    id,
    name: id,
    repo: null,
    createdAt: 0,
    parentId,
    path: null,
    manifest: null,
    workspace: null,
    inspectedAt: null,
    icon: null,
  };
}

function project(tasks: Task[], fields: Partial<Project> = {}): Project {
  return {
    id: 'p',
    name: 'Store',
    key: 'STO',
    description: '',
    createdAt: 0,
    services: [service('web'), service('api')],
    tasks,
    website: null,
    icon: null,
    path: null,
    banner: null,
    workspace: null,
    ...fields,
  };
}

describe('formatDuration', () => {
  it('writes minutes as ClickUp does, for estimates in older activity', () => {
    expect(formatDuration(45)).toBe('45m');
    expect(formatDuration(180)).toBe('3h');
    expect(formatDuration(150)).toBe('2h 30m');
  });
});

describe('sizeOf and assigneesOf', () => {
  const tasks = [
    task({ id: 'parent', size: 'M', assignees: ['you'] }),
    task({ id: 'child', parentId: 'parent', size: 'S', assignees: ['ana', 'you'] }),
    task({ id: 'grandchild', parentId: 'child', size: 'XS', assignees: ['bot'], status: 'done' }),
    task({ id: 'archived', parentId: 'parent', size: 'XL', assignees: ['ghost'], archived: true }),
  ];
  const parent = tasks[0] ?? task({ id: 'missing' });

  it('adds the sub-tasks as points at every depth, done ones included, archived ones not', () => {
    expect(sizeOf(tasks, parent)).toEqual({ own: 'M', points: 6, fromSubTasks: true });
    expect(pointsTotal([parent, task({ id: 'other', size: 'L' })], tasks)).toBe(11);
  });

  it('is null when no task in the tree has a size', () => {
    expect(sizeOf([task({ id: 'a' })], task({ id: 'a' }))).toEqual({ own: null, points: null, fromSubTasks: false });
    expect(pointsTotal([task({ id: 'a' })], [])).toBeNull();
  });

  it('writes points', () => {
    expect(formatPoints(1)).toBe('1 pt');
    expect(formatPoints(13)).toBe('13 pts');
  });

  it('lists its own people first, then the sub-tasks’ new ones, once each', () => {
    expect(assigneesOf(tasks, parent)).toEqual({
      own: ['you'],
      fromSubTasks: ['ana', 'bot'],
      all: ['you', 'ana', 'bot'],
    });
  });
});

describe('matches', () => {
  const tasks = [
    task({ id: 'a', number: 12, title: 'Checkout page', status: 'inProgress', priority: 'high', serviceIds: ['web'] }),
    task({
      id: 'b',
      title: 'Rate limits',
      description: 'On the **API** gateway',
      serviceIds: ['api'],
      tags: ['infra'],
    }),
    task({ id: 'c', title: 'Old idea', archived: true }),
    task({ id: 'd', title: 'Parent', assignees: [] }),
    task({ id: 'e', title: 'Child', parentId: 'd', assignees: ['ana'] }),
  ];
  const p = project(tasks);
  const shown = (filter: Parameters<typeof matches>[2]) => tasks.filter((t) => matches(p, t, filter)).map((t) => t.id);

  it('lets everything not archived through an empty filter, and only archived ones when asked', () => {
    expect(shown({})).toEqual(['a', 'b', 'd', 'e']);
    expect(shown({ archived: true })).toEqual(['c']);
  });

  it('searches the title and the description, case aside', () => {
    expect(shown({ text: 'CHECKOUT' })).toEqual(['a']);
    expect(shown({ text: 'api gateway' })).toEqual([]);
    expect(shown({ text: 'gateway' })).toEqual(['b']);
  });

  it('finds a task by its key or its number', () => {
    expect(shown({ text: 'sto-12' })).toEqual(['a']);
    expect(shown({ text: '12' })).toEqual(['a']);
  });

  it('combines conditions with and, values within one with or', () => {
    expect(shown({ statuses: ['inProgress', 'done'] })).toEqual(['a']);
    expect(shown({ statuses: ['todo'], services: ['api'] })).toEqual(['b']);
    expect(shown({ priorities: ['high', 'none'], tags: ['infra'] })).toEqual(['b']);
  });

  it('knows "none" for priority, services and tags', () => {
    expect(shown({ priorities: ['none'] })).toEqual(['b', 'd', 'e']);
    expect(shown({ services: ['none'] })).toEqual(['d', 'e']);
    expect(shown({ tags: ['none'] })).toEqual(['a', 'd', 'e']);
  });

  it('counts a parent for its sub-tasks’ people', () => {
    expect(shown({ members: ['ana'] })).toEqual(['d', 'e']);
    expect(shown({ members: ['none'] })).toEqual(['a', 'b']);
  });
});

describe('due dates', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 12, 10));
  });
  afterEach(() => vi.useRealTimers());

  it('labels today and tomorrow, and a past date as late until done', () => {
    expect(dueLabel(task({ id: 'a', due: '2026-12-12' }))).toEqual({ text: 'Today', late: false });
    expect(dueLabel(task({ id: 'a', due: '2026-12-13' }))).toEqual({ text: 'Tomorrow', late: false });
    expect(dueLabel(task({ id: 'a', due: '2026-12-01' }))?.late).toBe(true);
    expect(dueLabel(task({ id: 'a', due: '2026-12-01', status: 'done' }))?.late).toBe(false);
    expect(dueLabel(task({ id: 'a' }))).toBeNull();
  });

  it('filters overdue and this week', () => {
    const tasks = [
      task({ id: 'late', due: '2026-12-01' }),
      task({ id: 'lateDone', due: '2026-12-01', status: 'done' }),
      task({ id: 'soon', due: '2026-12-18' }),
      task({ id: 'later', due: '2027-01-30' }),
      task({ id: 'undated' }),
    ];
    const p = project(tasks);
    const shown = (dues: ('overdue' | 'week' | 'none')[]) =>
      tasks.filter((t) => matches(p, t, { dues })).map((t) => t.id);
    expect(shown(['overdue'])).toEqual(['late']);
    expect(shown(['week'])).toEqual(['soon']);
    expect(shown(['none'])).toEqual(['undated']);
  });
});

const TEAM: WorkflowColumn[] = [
  { id: 'someday', name: 'Someday', category: 'backlog', hidden: true },
  { id: 'ideas', name: 'Ideas', category: 'backlog' },
  { id: 'todo', name: 'Todo', category: 'todo' },
  { id: 'doing', name: 'Doing', category: 'started', colour: 'warning' },
  { id: 'codeReview', name: 'Code review', category: 'review' },
  { id: 'staging', name: 'Staging', category: 'review' },
  { id: 'shipped', name: 'Shipped', category: 'done' },
];

describe('board helpers', () => {
  it('puts you on a task in progress that has no one', () => {
    expect(staffed(null, { status: 'inProgress', assignees: [] }).assignees).toEqual(['you']);
    expect(staffed(null, { status: 'inProgress', assignees: ['ana'] }).assignees).toEqual(['ana']);
    expect(staffed(null, { status: 'todo', assignees: [] }).assignees).toEqual([]);
    expect(staffed(null, { status: 'inTesting', assignees: [] }).assignees).toEqual([]);
    expect(staffed({ workflow: TEAM }, { status: 'doing', assignees: [] }).assignees).toEqual(['you']);
  });

  it('reads a board with columns of its own, and the default one', () => {
    expect(columnsOf(null).map((c) => c.id)).toEqual([
      'backlog',
      'draft',
      'todo',
      'inProgress',
      'inTesting',
      'inReview',
      'waitingForMerge',
      'done',
    ]);
    expect(columnsOf({ workflow: [] })).toHaveLength(8);
    const team = { workflow: TEAM };
    expect(startColumn(team)).toBe('doing');
    expect(firstOf(team, 'backlog')).toBe('ideas');
    expect(isDone(team, 'shipped')).toBe(true);
    expect(isDone(team, 'done')).toBe(true);
    expect(isStarted(team, 'staging')).toBe(true);
    expect(isStarted(null, 'waitingForMerge')).toBe(true);
    expect(categoryOf(null, 'inTesting')).toBe('started');
    // A column the board lost reads as its default one, or as a todo column.
    expect(columnOf(team, 'inReview').category).toBe('review');
    expect(columnOf(team, 'gone')).toEqual({ id: 'gone', name: 'gone', category: 'todo' });
    expect(ownColumn(team, 'inReview')).toBe('codeReview');
    expect(ownColumn(team, 'staging')).toBe('staging');
    // Hidden columns stay out of the pickers, but the one a task is in.
    expect(shownColumns(team).map((c) => c.id)).not.toContain('someday');
    expect(shownColumns(team, 'someday').map((c) => c.id)).toContain('someday');
    expect(columnId('Waiting for tag!', TEAM)).toBe('waitingForTag');
    expect(columnId('Doing', TEAM)).toBe('doing2');
  });

  it('counts the Markdown checklist, any bullet, either x', () => {
    expect(checklist('- [x] one\n* [ ] two\n  + [X] three\nnot - [x] an item\n- [] nor this')).toEqual({
      done: 2,
      total: 3,
    });
  });

  it('sorts versions newest first, numbers as numbers', () => {
    const tasks = ['0.9.0', '0.10.0', '0.2.0', '0.10.0'].map((version, i) => task({ id: String(i), version }));
    expect(versionsOf([...tasks, task({ id: 'x' })])).toEqual(['0.10.0', '0.9.0', '0.2.0']);
  });

  it('reads a column’s WIP limit only when it is a positive number', () => {
    const p = project([], { settings: { 'board.wipLimits': { inProgress: 3, inReview: 0, todo: 'many' } } });
    expect(wipLimit(p, 'inProgress')).toBe(3);
    expect(wipLimit(p, 'inReview')).toBeNull();
    expect(wipLimit(p, 'todo')).toBeNull();
    expect(wipLimit(project([]), 'inProgress')).toBeNull();
  });

  it('counts the filter’s conditions, the search aside', () => {
    expect(filterCount({ text: 'x' })).toBe(0);
    expect(filterCount({ statuses: ['todo', 'done'], tags: [], members: ['you'], archived: true })).toBe(3);
  });

  it('hides a monorepo once it is split into sub-services', () => {
    const shown = shownServices([service('mono'), service('pkg-a', 'mono'), service('single')]);
    expect(shown.map((s) => s.id)).toEqual(['pkg-a', 'single']);
  });
});

describe('workProgress', () => {
  const parent = task({ id: 'parent', description: '- [x] one\n- [ ] two' });
  const tasks = [
    parent,
    task({ id: 'a', parentId: 'parent', status: 'done' }),
    task({ id: 'b', parentId: 'parent' }),
    task({ id: 'c', parentId: 'parent' }),
  ];

  it('counts the sub-tasks done and the checklist ticked together, in words too', () => {
    expect(workProgress(tasks, parent)).toEqual({
      done: 2,
      total: 5,
      label: '1 of 3 sub-tasks done, 1 of 2 checklist items ticked',
    });
  });

  it('counts only what is asked, and nothing when there is nothing to count', () => {
    expect(workProgress(tasks, parent, { subTasks: true, checklist: false })).toEqual({
      done: 1,
      total: 3,
      label: '1 of 3 sub-tasks done',
    });
    expect(workProgress(tasks, task({ id: 'lone' }))).toBeNull();
  });
});

describe('pullsOfTask', () => {
  const [a, b, c] = ['https://github.com/h/core/pull/1', 'https://github.com/h/api/pull/2', 'https://x/3'];
  it('reads an older task’s one link as its list', () => {
    expect(pullsOfTask({ pullRequest: a })).toEqual([a]);
    expect(pullsOfTask({ pullRequest: null })).toEqual([]);
  });
  it('keeps the one link as the first, as the backend does', () => {
    expect(pullsOfTask({ pullRequest: a, pullRequests: [a, b] })).toEqual([a, b]);
    expect(pullsOfTask({ pullRequest: c, pullRequests: [a, b] })).toEqual([c, b]);
    expect(pullsOfTask({ pullRequest: null, pullRequests: [a, b] })).toEqual([b]);
  });
});
