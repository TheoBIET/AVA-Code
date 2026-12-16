import { describe, expect, it } from 'vitest';

import type { Project, Task, TaskFilter } from './api';
import { boardTasks, parentsOf, showsParent, subTaskModeOf, taskName } from './boardTasks';
import { filterCount, pointsTotal } from './tasks';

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

function project(tasks: Task[], fields: Partial<Project> = {}): Project {
  return {
    id: 'p',
    name: 'Store',
    key: 'STO',
    description: '',
    createdAt: 0,
    services: [],
    tasks,
    website: null,
    icon: null,
    path: null,
    banner: null,
    workspace: null,
    ...fields,
  };
}

// An epic with two sub-tasks, one of which has its own; a feature with one; a lone task.
const tasks = [
  task({ id: 'epic', type: 'epic', status: 'inProgress', size: 'L' }),
  task({ id: 'a', parentId: 'epic', status: 'done', size: 'S', assignees: ['ana'] }),
  task({ id: 'b', parentId: 'epic', status: 'inProgress', size: 'M' }),
  task({ id: 'b1', parentId: 'b', status: 'todo', size: 'XS', assignees: ['ana'] }),
  task({ id: 'feature', status: 'todo' }),
  task({ id: 'f1', parentId: 'feature', status: 'inReview', priority: 'high' }),
  task({ id: 'lone', status: 'todo', priority: 'high' }),
  task({ id: 'gone', parentId: 'lone', archived: true }),
];
const p = project(tasks);
const ids = (list: Task[]) => list.map((t) => t.id);
const shown = (filter: TaskFilter, mode: Parameters<typeof boardTasks>[2]) => ids(boardTasks(p, filter, mode).tasks);

describe('boardTasks', () => {
  it('shows the tasks without a parent when sub-tasks are hidden, as the board always did', () => {
    expect(shown({}, 'hidden')).toEqual(['epic', 'feature', 'lone']);
  });

  it('shows every sub-task as a card of its own, at every depth, in the board’s order', () => {
    expect(shown({}, 'cards')).toEqual(['epic', 'a', 'b', 'b1', 'feature', 'f1', 'lone']);
    // Archived ones stay off, as the filter says.
    expect(shown({ archived: true }, 'cards')).toEqual(['gone']);
  });

  it('applies the filters to sub-tasks too', () => {
    expect(shown({ priorities: ['high'] }, 'cards')).toEqual(['f1', 'lone']);
    expect(shown({ statuses: ['todo'] }, 'cards')).toEqual(['b1', 'feature', 'lone']);
  });

  it('nests the sub-tasks that pass the filters, and keeps a parent whose sub-tasks do', () => {
    const nested = boardTasks(p, {}, 'nested');
    expect(ids(nested.tasks)).toEqual(['epic', 'feature', 'lone']);
    expect(ids(nested.subsOf('epic'))).toEqual(['a', 'b']);
    // The archived sub-task stays off.
    expect(ids(nested.subsOf('lone'))).toEqual([]);

    const high = boardTasks(p, { priorities: ['high'] }, 'nested');
    expect(ids(high.tasks)).toEqual(['feature', 'lone']);
    expect(ids(high.subsOf('feature'))).toEqual(['f1']);
  });

  it('folds every sub-task under its parent when hidden, for the list', () => {
    expect(ids(boardTasks(p, { priorities: ['high'] }, 'hidden').subsOf('epic'))).toEqual(['a', 'b']);
    expect(boardTasks(p, {}, 'cards').subsOf('epic')).toEqual([]);
  });

  it('focuses on parents: their direct sub-tasks alone, in their columns', () => {
    expect(shown({ parents: ['epic'] }, 'hidden')).toEqual(['a', 'b']);
    expect(shown({ parents: ['epic', 'feature'] }, 'hidden')).toEqual(['a', 'b', 'f1']);
    // As cards, the sub-tasks' own come too.
    expect(shown({ parents: ['epic'] }, 'cards')).toEqual(['a', 'b', 'b1']);
    // Nested, under the sub-task they belong to.
    const nested = boardTasks(p, { parents: ['epic'] }, 'nested');
    expect(ids(nested.tasks)).toEqual(['a', 'b']);
    expect(ids(nested.subsOf('b'))).toEqual(['b1']);
    // With the other filters.
    expect(shown({ parents: ['epic'], members: ['ana'] }, 'hidden')).toEqual(['a', 'b']);
    expect(shown({ parents: ['epic'], statuses: ['done'] }, 'hidden')).toEqual(['a']);
    // A parent that went shows nothing.
    expect(shown({ parents: ['nope'] }, 'cards')).toEqual([]);
  });

  it('counts the focus as a filter', () => {
    expect(filterCount({ parents: ['epic'] })).toBe(1);
    expect(filterCount({ parents: [] })).toBe(0);
  });
});

describe('sub-task modes and names', () => {
  it('reads a saved mode, hidden for anything else', () => {
    expect(subTaskModeOf('cards')).toBe('cards');
    expect(subTaskModeOf('nested')).toBe('nested');
    expect(subTaskModeOf(undefined)).toBe('hidden');
    expect(subTaskModeOf('tree')).toBe('hidden');
  });

  it('lists the parents to focus on, open ones first, archived and childless ones out', () => {
    const done = project([...tasks, task({ id: 'old', status: 'done' }), task({ id: 'o1', parentId: 'old' })]);
    expect(ids(parentsOf(done))).toEqual(['epic', 'b', 'feature', 'old']);
  });

  it('names a task by its key and its title, cut short', () => {
    const named = project([task({ id: 'x', number: 12, title: 'A very long title that goes on' })]);
    const x = named.tasks[0] ?? task({ id: 'missing' });
    expect(taskName(named, x, 12)).toBe('STO-12 A very long…');
    expect(taskName(p, task({ id: 'y', title: 'Short' }))).toBe('Short');
  });

  it('says the parent on a sub-task’s card unless the board is focused on that parent alone', () => {
    const b1 = task({ id: 'b1', parentId: 'b' });
    expect(showsParent(b1, [])).toBe(true);
    expect(showsParent(b1, ['b'])).toBe(false);
    expect(showsParent(b1, ['b', 'epic'])).toBe(true);
    expect(showsParent(task({ id: 'epic' }), [])).toBe(false);
  });

  it('counts each card’s own size when sub-tasks are cards of their own', () => {
    const cards = boardTasks(p, {}, 'cards').tasks;
    // L 5 + S 2 + M 3 + XS 1, each once.
    expect(pointsTotal(cards, p.tasks, true)).toBe(11);
    // With sub-tasks rolled up, the parents alone carry them.
    expect(pointsTotal(boardTasks(p, {}, 'hidden').tasks, p.tasks)).toBe(11);
  });
});
