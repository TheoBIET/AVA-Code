import { describe, expect, it, vi } from 'vitest';

import type { WorkflowColumn } from './api';
import { added, shifted, withColumn } from './workflow';

vi.mock('./api', () => ({ api: {} }));
vi.mock('./optimistic', () => ({ optimistic: vi.fn() }));

const COLUMNS: WorkflowColumn[] = [
  { id: 'backlog', name: 'Backlog', category: 'backlog' },
  { id: 'todo', name: 'Todo', category: 'todo' },
  { id: 'parked', name: 'Parked', category: 'todo', hidden: true },
  { id: 'doing', name: 'Doing', category: 'started' },
  { id: 'review', name: 'Review', category: 'review' },
  { id: 'done', name: 'Done', category: 'done' },
];
const project = { workflow: COLUMNS };
const ids = (columns: WorkflowColumn[] | null) => columns?.map((c) => c.id);

describe('editing a workflow', () => {
  it('moves a column past the hidden ones on the board, and step by step in settings', () => {
    expect(ids(shifted(project, 'doing', -1))).toEqual(['backlog', 'doing', 'parked', 'todo', 'review', 'done']);
    expect(ids(shifted(project, 'doing', -1, false))).toEqual(['backlog', 'todo', 'doing', 'parked', 'review', 'done']);
    expect(shifted(project, 'backlog', -1)).toBeNull();
    expect(shifted(project, 'done', 1)).toBeNull();
  });

  it('adds a column of the same kind after one, with a name of its own', () => {
    const { columns, id } = added(project, 'doing');
    expect(id).toBe('newColumn');
    expect(columns[4]).toEqual({ id: 'newColumn', name: 'New column', category: 'started' });
    const again = added({ workflow: columns }, null);
    expect(again.columns.at(-1)).toMatchObject({ id: 'newColumn2', name: 'New column 2', category: 'done' });
  });

  it('changes one column and leaves the default board’s ids as they are', () => {
    expect(withColumn(project, 'doing', { name: 'Building' })[3]?.name).toBe('Building');
    expect(withColumn({}, 'inReview', { colour: 'success' })[5]).toMatchObject({
      id: 'inReview',
      colour: 'success',
    });
  });
});
