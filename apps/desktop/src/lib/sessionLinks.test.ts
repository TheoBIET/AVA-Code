import { describe, expect, it } from 'vitest';

import type { SessionLink } from './api';
import { linkLabel, linkTitle, linkWords } from './sessionLinks';

const link = (fields: Partial<SessionLink> = {}): SessionLink => ({
  library: 'libs/core',
  consumer: 'api',
  package: '@acme/core',
  kind: 'node',
  manager: 'pnpm',
  state: 'linked',
  reason: null,
  byHand: 'rm -rf api/node_modules/@acme/core && ln -s libs/core api/node_modules/@acme/core',
  ...fields,
});

describe('session links', () => {
  it('reads as the library into its consumer', () => {
    expect(linkLabel(link())).toBe('linked: libs/core → api');
    expect(linkWords(link({ state: 'notLinked' }))).toEqual({ word: 'not linked', tone: 'warning' });
    expect(linkWords(link({ state: 'pending' })).tone).toBe('quiet');
  });

  it('says why and how by hand only when it is not linked', () => {
    expect(linkTitle(link())).toBe('@acme/core (pnpm)');
    const title = linkTitle(link({ state: 'notLinked', manager: "Yarn Plug'n'Play", reason: 'No node_modules.' }));
    expect(title).toContain('No node_modules.');
    expect(title).toContain('By hand: rm -rf');
  });
});
