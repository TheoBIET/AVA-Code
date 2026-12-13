import { describe, expect, it } from 'vitest';

import type { Project } from './api';
import { findPullUrl, parsePullUrl, projectOfPull } from './pulls';
import { sampleProjects } from './sampleData';

describe('pull request links', () => {
  it('reads a pull request link', () => {
    expect(parsePullUrl('https://github.com/halden/store-web/pull/231')).toEqual({
      owner: 'halden',
      repo: 'store-web',
      number: 231,
      url: 'https://github.com/halden/store-web/pull/231',
    });
  });

  it('takes its tail, a missing scheme and spaces around it', () => {
    const url = 'https://github.com/halden/store-web/pull/231';
    expect(parsePullUrl(' https://github.com/halden/store-web/pull/231/files ')?.url).toBe(url);
    expect(parsePullUrl('https://github.com/halden/store-web/pull/231#discussion_r12')?.url).toBe(url);
    expect(parsePullUrl('https://github.com/halden/store-web/pull/231?w=1')?.url).toBe(url);
    expect(parsePullUrl('github.com/halden/store-web/pull/231')?.url).toBe(url);
    expect(parsePullUrl('http://www.github.com/halden/store-web/pull/231')?.url).toBe(url);
  });

  it('refuses other links', () => {
    expect(parsePullUrl('https://github.com/halden/store-web/issues/231')).toBeNull();
    expect(parsePullUrl('https://github.com/halden/store-web/pull/abc')).toBeNull();
    expect(parsePullUrl('https://github.com/halden/store-web/pull/0')).toBeNull();
    expect(parsePullUrl('https://gitlab.com/halden/store-web/pull/1')).toBeNull();
    expect(parsePullUrl('https://github.com/halden/store-web/pull/231x')).toBeNull();
    expect(parsePullUrl('stripe elements')).toBeNull();
  });

  it('finds one in a pasted line', () => {
    expect(findPullUrl('review https://github.com/halden/payments-api/pull/88 please')?.number).toBe(88);
    expect(findPullUrl('nothing here')).toBeNull();
  });

  it('knows which project has the repository', () => {
    const projects: Project[] = sampleProjects();
    const pull = parsePullUrl('https://github.com/Halden/Payments-API/pull/88');
    expect(pull && projectOfPull(projects, pull)?.id).toBe('sample-checkout');
    const unknown = parsePullUrl('https://github.com/vercel/next.js/pull/1');
    expect(unknown && projectOfPull(projects, unknown)).toBeNull();
  });
});
