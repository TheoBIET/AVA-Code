import { describe, expect, it } from 'vitest';

import type { Project, Property, Service, Task } from './api';
import {
  knownValues,
  propertiesMatch,
  propertyFilterCount,
  propertyOfKey,
  rollupOf,
  toggled,
  uniqueName,
  withValue,
} from './properties';
import { filterCount, matches, taskFields } from './tasks';

const PROJECT_PROPERTY: Property = {
  id: 'project',
  name: 'Project',
  type: 'multiSelect',
  options: [
    { id: 'odp', name: 'ODP' },
    { id: 'oecp', name: 'OECP' },
    { id: 'dae', name: 'DAE' },
  ],
};
const TIER: Property = {
  id: 'tier',
  name: 'Tier',
  type: 'select',
  options: [
    { id: 't2', name: '2' },
    { id: 't3', name: '3' },
  ],
};

const service = (id: string, properties: Service['properties']): Service => ({
  id,
  name: id,
  repo: null,
  createdAt: 1,
  parentId: null,
  path: null,
  manifest: null,
  workspace: null,
  inspectedAt: null,
  icon: null,
  properties,
});

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: id,
  description: '',
  status: 'todo',
  serviceId: null,
  serviceIds: [],
  parentId: null,
  createdAt: 1,
  priority: null,
  pullRequest: null,
  issue: null,
  version: null,
  due: null,
  ...extra,
});

const project = (tasks: Task[] = []): Project =>
  ({
    id: 'p',
    name: 'P',
    description: '',
    createdAt: 1,
    website: null,
    icon: null,
    path: null,
    banner: null,
    workspace: null,
    properties: [PROJECT_PROPERTY, TIER],
    services: [
      service('bridge', { project: ['oecp', 'odp'], tier: ['t3'] }),
      service('web', { project: ['dae'], tier: ['t2'] }),
    ],
    tasks,
  }) satisfies Project;

describe('properties', () => {
  it('keeps the values that still mean something, in the options’ order', () => {
    expect(knownValues(project(), { project: ['dae', 'gone', 'odp'], tier: ['t3', 't2'], gone: ['x'] })).toEqual({
      project: ['odp', 'dae'],
      tier: ['t2'],
    });
    expect(knownValues({}, { project: ['odp'] })).toEqual({});
  });

  it('rolls up the task’s services’ values', () => {
    const p = project();
    expect(rollupOf(p, task('a', { serviceIds: ['bridge', 'web'] }))).toEqual({
      project: ['odp', 'oecp', 'dae'],
      tier: ['t2', 't3'],
    });
    expect(rollupOf(p, task('b'))).toEqual({});
  });

  it('picks options as each kind takes them', () => {
    expect(toggled(TIER, ['t2'], 't3')).toEqual(['t3']);
    expect(toggled(TIER, ['t2'], 't2')).toEqual([]);
    expect(toggled(PROJECT_PROPERTY, ['odp'], 'dae')).toEqual(['odp', 'dae']);
    expect(toggled(PROJECT_PROPERTY, ['odp', 'dae'], 'odp')).toEqual(['dae']);
    expect(withValue({ tier: ['t2'] }, 'tier', [])).toEqual({});
    expect(withValue({}, 'tier', ['t3'])).toEqual({ tier: ['t3'] });
  });

  it('filters by a property and by its rollup', () => {
    const own = task('own', { properties: { project: ['odp'] } });
    const impacted = task('impacted', { serviceIds: ['bridge'] });
    const none = task('none');
    const p = project([own, impacted, none]);
    const pass = (filter: Record<string, string[]>) =>
      p.tasks.filter((t) => propertiesMatch(p, t, filter)).map((t) => t.id);
    expect(pass({ project: ['odp'] })).toEqual(['own']);
    expect(pass({ 'via:project': ['odp'] })).toEqual(['impacted']);
    expect(pass({ project: ['none'] })).toEqual(['impacted', 'none']);
    expect(pass({ project: ['odp'], 'via:project': ['none'] })).toEqual(['own']);
    expect(pass({ project: [] })).toEqual(['own', 'impacted', 'none']);
    // Through the board's filter too, counted as one condition each.
    expect(p.tasks.filter((t) => matches(p, t, { properties: { 'via:tier': ['t3'] } })).map((t) => t.id)).toEqual([
      'impacted',
    ]);
    expect(filterCount({ tags: ['x'], properties: { project: ['odp'], 'via:tier': [], tier: ['t2'] } })).toBe(3);
    expect(propertyFilterCount(undefined)).toBe(0);
  });

  it('names the property a key reads, its rollup or itself', () => {
    expect(propertyOfKey(project(), 'via:tier')).toEqual({ property: TIER, via: true });
    expect(propertyOfKey(project(), 'project')?.via).toBe(false);
    expect(propertyOfKey(project(), 'gone')).toBeNull();
  });

  it('sends the task’s values back with its fields', () => {
    expect(taskFields(task('a', { properties: { tier: ['t2'] } })).properties).toEqual({ tier: ['t2'] });
    expect(taskFields(task('b')).properties).toEqual({});
  });

  it('gives a new property a name no other has', () => {
    expect(uniqueName('Labels', [{ name: 'labels' }, { name: 'Labels 2' }])).toBe('Labels 3');
  });
});
