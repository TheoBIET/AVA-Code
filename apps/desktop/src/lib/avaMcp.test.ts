import { describe, expect, it } from 'vitest';

import { avaServersFor, hasAddon } from './avaMcp';

const given = (addons: string[] | null, tabLayout: { order: string[]; hidden: string[] } | null = null) =>
  avaServersFor({ addons, tabLayout })
    .filter((s) => s.given)
    .map((s) => s.name);

describe('AVA servers a project gives', () => {
  it('gives the core servers, and the add-ons the project has', () => {
    expect(given([])).toEqual(['ava-board', 'ava-orchestrator', 'ava-ask', 'ava-pages']);
    expect(given(['memory', 'design'])).toEqual([
      'ava-board',
      'ava-orchestrator',
      'ava-ask',
      'ava-memory',
      'ava-design',
      'ava-pages',
    ]);
  });

  it('keeps what a project from before add-ons listed', () => {
    expect(given(null)).toEqual(['ava-board', 'ava-orchestrator', 'ava-ask', 'ava-memory', 'ava-pages']);
    expect(hasAddon({ addons: null, tabLayout: { order: ['design'], hidden: [] } }, 'design')).toBe(true);
    expect(given(null, { order: ['memory'], hidden: ['memory'] })).not.toContain('ava-memory');
  });

  it('says why a server is left out, and the lead gets every one with tools', () => {
    const design = avaServersFor({ addons: [], tabLayout: null }).find((s) => s.id === 'design');
    expect(design?.reason).toBe('Add the Design view to give it.');
    const lead = avaServersFor(null);
    expect(lead.every((s) => s.given)).toBe(true);
  });
});
