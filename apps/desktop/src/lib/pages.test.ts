import { describe, expect, it } from 'vitest';

import type { Project, Task } from './api';
import { doneAt, filterSummary, foldSlices, groupTasks, measureOf, pageTasks, sortForList, weekOf } from './pages';
import { PAGE_TEMPLATES, freeSlug, templatePage } from './pageTemplates';
import { PAGE_KINDS } from './profile';

const DAY = 86_400_000;
const NOW = new Date('2026-12-16T12:00:00').getTime();

function task(id: string, status: Task['status'], extra: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    description: '',
    status,
    serviceId: null,
    serviceIds: [],
    parentId: null,
    createdAt: 0,
    priority: null,
    pullRequest: null,
    issue: null,
    version: null,
    due: null,
    ...extra,
  };
}

const done = (id: string, daysAgo: number, extra: Partial<Task> = {}) =>
  task(id, 'done', {
    activity: [{ at: NOW - daysAgo * DAY, actor: 'you', action: 'status', from: 'inReview', to: 'done' }],
    ...extra,
  });

const project = (tasks: Task[]): Project =>
  ({
    id: 'p',
    name: 'P',
    description: '',
    createdAt: 0,
    services: [
      {
        id: 's1',
        name: 'API',
        repo: null,
        createdAt: 0,
        parentId: null,
        path: null,
        manifest: null,
        workspace: null,
        inspectedAt: null,
        icon: null,
      },
    ],
    tasks,
    website: null,
    icon: null,
    path: null,
    banner: null,
    workspace: null,
  }) satisfies Project;

describe('a page’s task blocks', () => {
  const tasks = [
    task('a', 'inProgress', { size: 'M', serviceIds: ['s1'], assignees: ['you'], type: 'bug', priority: 'high' }),
    task('b', 'todo', { size: 'S', tags: ['ui', 'web'] }),
    done('c', 2, { size: 'L', serviceIds: ['s1'] }),
    done('d', 20, { size: 'XS' }),
    task('e', 'done'),
    task('f', 'todo', { archived: true }),
  ];
  const p = project(tasks);

  it('filters as the board does, and by when a task was done', () => {
    expect(pageTasks(p, { statuses: ['todo'] }, NOW).map((t) => t.id)).toEqual(['b']);
    expect(pageTasks(p, { statuses: ['done'], doneWithin: 14 }, NOW).map((t) => t.id)).toEqual(['c']);
    expect(pageTasks(p, null, NOW)).toHaveLength(5);
    expect(doneAt(task('e', 'done'))).toBeNull();
  });

  it('counts tasks or their points', () => {
    expect(measureOf(tasks, 'tasks')).toBe(6);
    expect(measureOf(tasks, 'points')).toBe(3 + 2 + 5 + 1);
  });

  it('groups tasks by a field, in its own order or the largest first', () => {
    const byStatus = groupTasks(p, pageTasks(p, null, NOW), 'status', null, (id) => id, { now: NOW });
    expect(byStatus.map((s) => [s.key, s.value])).toEqual([
      ['todo', 1],
      ['inProgress', 1],
      ['done', 3],
    ]);
    const byService = groupTasks(p, pageTasks(p, null, NOW), 'service', 'points', (id) => id, { now: NOW });
    expect(byService[0]).toEqual({ key: 's1', label: 'API', value: 8 });
    expect(byService.find((s) => s.key === 'none')?.label).toBe('None');
    const byTag = groupTasks(p, pageTasks(p, null, NOW), 'tag', null, (id) => id, { now: NOW });
    expect(byTag.filter((s) => s.key !== 'none').map((s) => s.key)).toEqual(['ui', 'web']);
    const byMember = groupTasks(p, pageTasks(p, null, NOW), 'member', null, (id) => `@${id}`, { now: NOW });
    expect(byMember.find((s) => s.key === 'you')?.label).toBe('@you');
    expect(byMember.find((s) => s.key === 'none')?.label).toBe('No one');
  });

  it('draws the velocity as the last weeks, oldest first, empty weeks included', () => {
    const weeks = groupTasks(p, pageTasks(p, { statuses: ['done'] }, NOW), 'doneWeek', 'points', (id) => id, {
      now: NOW,
      weeks: 4,
    });
    expect(weeks).toHaveLength(4);
    expect(weeks.at(-1)?.key).toBe(weekOf(NOW));
    expect(weeks.at(-1)?.value).toBe(5);
    expect(weeks.map((w) => w.value).reduce((a, b) => a + b, 0)).toBe(6);
    expect(weekOf(new Date('2026-12-13T10:00:00').getTime())).toBe('2026-12-07');
  });

  it('lists started work first, then by priority', () => {
    expect(sortForList(pageTasks(p, null, NOW)).map((t) => t.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('folds a donut past five groups into Other', () => {
    const slices = Array.from({ length: 7 }, (_, i) => ({ key: `k${i}`, label: `K${i}`, value: 7 - i }));
    const folded = foldSlices(slices);
    expect(folded).toHaveLength(5);
    expect(folded.at(-1)).toEqual({ key: 'other', label: 'Other', value: 3 + 2 + 1 });
  });

  it('says what a filter keeps', () => {
    expect(filterSummary(p, null)).toBe('All tasks');
    expect(
      filterSummary(p, {
        statuses: ['todo', 'inProgress', 'inTesting', 'inReview', 'waitingForMerge'],
        types: ['bug'],
      }),
    ).toBe('Open · Bug');
    expect(filterSummary(p, { services: ['s1'], tags: ['ui'], doneWithin: 7 })).toBe('API · #ui · 7 days');
  });
});

describe('the pages’ templates in the browser preview', () => {
  it('only use blocks a page takes, with ids of their own', () => {
    for (const t of PAGE_TEMPLATES) {
      const page = templatePage(t.id);
      expect(page.blocks.every((b) => PAGE_KINDS.includes(b.kind))).toBe(true);
      expect(new Set(page.blocks.map((b) => b.id)).size).toBe(page.blocks.length);
    }
    expect(templatePage('blank').blocks).toEqual([]);
  });

  it('name a page after its title, numbered when taken', () => {
    expect(freeSlug('Sprint review', [])).toBe('sprint-review');
    expect(freeSlug('Weekly', ['weekly', 'weekly-2'])).toBe('weekly-3');
    expect(freeSlug('!!!', [])).toBe('page');
  });
});
