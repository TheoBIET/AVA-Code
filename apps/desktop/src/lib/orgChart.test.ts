import { describe, expect, it } from 'vitest';

import type { OrgChart } from './api';
import {
  type ChartNode,
  departmentAt,
  EMPTY_CHART,
  layout,
  makesLoop,
  managersOf,
  NODE_HEIGHT,
  withManager,
  withoutNode,
} from './orgChart';

const nodes: ChartNode[] = [
  { id: 'you', kind: 'you', name: 'You' },
  { id: 'orchestrator', kind: 'orchestrator', name: 'Orchestrator' },
  { id: 'p1', kind: 'person', name: 'Mara', person: { id: 'p1', name: 'Mara' } },
];

const chart = (links: OrgChart['links']): OrgChart => ({ ...EMPTY_CHART, links });

describe('org chart', () => {
  it('keeps one manager each and finds the line up', () => {
    let c = withManager(EMPTY_CHART, 'dev', 'lead');
    c = withManager(c, 'dev', 'orchestrator');
    c = withManager(c, 'orchestrator', 'you');
    expect(c.links).toEqual([
      { report: 'dev', manager: 'orchestrator' },
      { report: 'orchestrator', manager: 'you' },
    ]);
    expect(managersOf(c, 'dev')).toEqual(['orchestrator', 'you']);
    expect(withManager(c, 'dev', null).links).toHaveLength(1);
  });

  it('refuses loops', () => {
    const c = chart([
      { report: 'dev', manager: 'orchestrator' },
      { report: 'orchestrator', manager: 'you' },
    ]);
    expect(makesLoop(c, 'you', 'dev')).toBe(true);
    expect(makesLoop(c, 'dev', 'dev')).toBe(true);
    expect(makesLoop(c, 'dev', 'you')).toBe(false);
  });

  it('forgets a node with its lines', () => {
    const c = withoutNode(
      { ...chart([{ report: 'dev', manager: 'orchestrator' }]), nodes: [{ id: 'dev', x: 1, y: 2 }] },
      'dev',
    );
    expect(c).toEqual(EMPTY_CHART);
  });

  it('lays out what has no place by rows, and keeps the places saved', () => {
    const places = layout(nodes, { ...chart([]), nodes: [{ id: 'p1', x: 500, y: 0 }] });
    expect(places.get('p1')).toEqual({ x: 500, y: 0 });
    expect(places.get('you')?.y).toBe(0);
    // Past the placed node on its row.
    expect(places.get('you')?.x).toBeGreaterThan(500);
    expect(places.get('orchestrator')?.y).toBeGreaterThan(NODE_HEIGHT);
  });

  it('finds the smallest frame around a node', () => {
    const frame = (id: string, width: number) => ({ id, name: id, color: 'blue', x: 0, y: 0, width, height: 300 });
    const c = { ...EMPTY_CHART, departments: [frame('all', 2000), frame('eng', 400)] };
    expect(departmentAt(c, { x: 10, y: 10 })?.id).toBe('eng');
    expect(departmentAt(c, { x: 3000, y: 10 })).toBeNull();
  });
});
