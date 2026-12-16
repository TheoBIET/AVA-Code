import { describe, expect, it } from 'vitest';

import type { Project } from './api';
import { findPullUrl, parsePullUrl, projectOfPull, pullLabel, refOfUrl } from './pulls';
import { sampleProjects } from './sampleData';

describe('pull request links', () => {
  it('reads a pull request link', () => {
    expect(parsePullUrl('https://github.com/halden/store-web/pull/231')).toEqual({
      provider: 'github',
      host: 'github.com',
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

  it('reads a GitLab merge request link, on gitlab.com or an instance', () => {
    expect(parsePullUrl('https://gitlab.com/halden/store/email-worker/-/merge_requests/17/diffs')).toEqual({
      provider: 'gitlab',
      host: 'gitlab.com',
      owner: 'halden/store',
      repo: 'email-worker',
      number: 17,
      url: 'https://gitlab.com/halden/store/email-worker/-/merge_requests/17',
    });
    const own = parsePullUrl('GitLab.Halden.dev/platform/infra/-/merge_requests/4#note_9');
    expect(own?.url).toBe('https://gitlab.halden.dev/platform/infra/-/merge_requests/4');
    expect(own && pullLabel(own)).toBe('!4');
    expect(parsePullUrl('https://gitlab.com/infra/-/merge_requests/4')).toBeNull();
    expect(parsePullUrl('https://gitlab.com/halden/infra/-/issues/4')).toBeNull();
  });

  it('knows which project has the GitLab project', () => {
    const projects: Project[] = sampleProjects();
    const mr = parsePullUrl('https://gitlab.com/halden/store/email-worker/-/merge_requests/17');
    expect(mr && projectOfPull(projects, mr)?.id).toBe('sample-checkout');
    const elsewhere = parsePullUrl('https://gitlab.example.org/halden/store/email-worker/-/merge_requests/17');
    expect(elsewhere && projectOfPull(projects, elsewhere)).toBeNull();
  });
});

describe('a link as its number', () => {
  it('names a pull request with #, a merge request with !', () => {
    expect(refOfUrl('https://github.com/halden/store-web/pull/231')).toBe('#231');
    expect(refOfUrl('https://github.com/halden/store-web/issues/9')).toBe('#9');
    expect(refOfUrl('https://gitlab.halden.dev/halden/store/api/-/merge_requests/17')).toBe('!17');
    expect(refOfUrl('https://example.com/docs')).toBeNull();
    expect(refOfUrl(null)).toBeNull();
  });
});
