import type { PageFilter, PageTemplate, ProfileBlock, ProfileBlockKind, ProjectPage } from './api';
import { newBlock } from './profile';

/**
 * The pages' templates for the browser preview (`pnpm dev:web`): the same as `pages.rs`'s `template_doc`, which the app
 * uses.
 */

export const PAGE_TEMPLATES: PageTemplate[] = [
  {
    id: 'weekly',
    label: 'Weekly',
    about: 'The week at a glance: what is in progress, in review and shipped, and the week’s notes.',
  },
  {
    id: 'sprintPlanning',
    label: 'Sprint planning',
    about: 'What is ready, the backlog, and the open work by service and by person.',
  },
  {
    id: 'sprintReview',
    label: 'Sprint review',
    about: 'What shipped in the last two weeks, the velocity in points a week, and what to change.',
  },
  {
    id: 'servicesHealth',
    label: 'Services health',
    about: 'Each service’s state, its open bugs and the open work by status.',
  },
  { id: 'blank', label: 'Blank', about: 'An empty page to fill with blocks.' },
];

const OPEN = ['todo', 'inProgress', 'inTesting', 'inReview', 'waitingForMerge'] as PageFilter['statuses'];
const STARTED = ['inProgress', 'inTesting', 'inReview', 'waitingForMerge'] as PageFilter['statuses'];

type Spec = [ProfileBlockKind, number, number, Partial<ProfileBlock>?];

function blocks(specs: Spec[]): ProfileBlock[] {
  return specs.map(([kind, w, h, extra], i) => newBlock(kind, { id: `b${i + 1}`, w, h, ...extra }));
}

const count = (title: string, filter: PageFilter, points = false): Spec => [
  'taskCount',
  1,
  1,
  { title, filter, measure: points ? 'points' : null },
];

export function templatePage(id: string): Pick<ProjectPage, 'title' | 'columns' | 'blocks' | 'template'> {
  const label = PAGE_TEMPLATES.find((t) => t.id === id)?.label ?? 'Page';
  const done14: PageFilter = { statuses: ['done'], doneWithin: 14 };
  const specs: Record<string, Spec[]> = {
    weekly: [
      count('In progress', { statuses: ['inProgress'] }),
      count('In review', { statuses: ['inTesting', 'inReview', 'waitingForMerge'] }),
      count('Shipped', { statuses: ['done'], doneWithin: 7 }),
      count('Overdue', { dues: ['overdue'] }),
      ['note', 2, 1, { title: 'Notes', text: 'Decisions, blockers and the focus for next week.' }],
      ['taskList', 3, 2, { title: 'In progress', filter: { statuses: STARTED } }],
      ['taskList', 3, 2, { title: 'Shipped this week', filter: { statuses: ['done'], doneWithin: 7 } }],
      ['activity', 4, 2, { title: 'Time on the project' }],
      ['shipped', 2, 2],
    ],
    sprintPlanning: [
      count('Ready', { statuses: ['todo'] }),
      count('Points ready', { statuses: ['todo'] }, true),
      count('Backlog', { statuses: ['backlog'] }),
      count('Urgent or high', { statuses: OPEN, priorities: ['urgent', 'high'] }),
      ['note', 2, 1, { title: 'Sprint goal', text: 'What this sprint is for, in a sentence.' }],
      ['taskList', 3, 2, { title: 'Ready', filter: { statuses: ['todo'] } }],
      ['taskList', 3, 2, { title: 'Backlog', filter: { statuses: ['backlog'] } }],
      [
        'taskChart',
        3,
        2,
        {
          title: 'Open work by service',
          filter: { statuses: OPEN },
          field: 'service',
          chart: 'bar',
          measure: 'points',
        },
      ],
      [
        'taskChart',
        3,
        2,
        { title: 'Open work by person', filter: { statuses: OPEN }, field: 'member', chart: 'donut' },
      ],
    ],
    sprintReview: [
      count('Shipped', done14),
      count('Points shipped', done14, true),
      count('Bugs fixed', { ...done14, types: ['bug'] }),
      count('Still in progress', { statuses: STARTED }),
      ['note', 2, 1, { title: 'Retro', text: 'What went well, what to change.' }],
      [
        'taskChart',
        4,
        2,
        {
          title: 'Velocity, points a week',
          filter: { statuses: ['done'] },
          field: 'doneWeek',
          chart: 'bar',
          measure: 'points',
        },
      ],
      ['taskChart', 2, 2, { title: 'Shipped by type', filter: done14, field: 'type', chart: 'donut' }],
      ['taskList', 6, 2, { title: 'Shipped this sprint', filter: done14 }],
    ],
    servicesHealth: [
      ['services', 6, 2],
      [
        'taskChart',
        3,
        2,
        { title: 'Open bugs by service', filter: { statuses: OPEN, types: ['bug'] }, field: 'service', chart: 'bar' },
      ],
      [
        'taskChart',
        3,
        2,
        { title: 'Open work by status', filter: { statuses: OPEN }, field: 'status', chart: 'donut' },
      ],
      ['taskList', 6, 2, { title: 'Open bugs', filter: { statuses: OPEN, types: ['bug'] } }],
    ],
  };
  return { title: label, columns: 6, template: id, blocks: blocks(specs[id] ?? []) };
}

/** A title as a page's slug, numbered when taken (`pages.rs`'s `free_slug`). */
export function freeSlug(title: string, taken: string[]): string {
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 44)
      .replace(/-+$/, '') || 'page';
  let slug = base;
  for (let n = 2; taken.includes(slug); n++) slug = `${base}-${n}`;
  return slug;
}
