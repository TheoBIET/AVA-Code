import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ACTIVITY_MS,
  FLASH_MS,
  authorColor,
  forgetActivity,
  getActivity,
  getTouched,
  hasActivity,
  ingestState,
  recordActivity,
  rootOfFile,
} from './activity';
import type { DesignChanged } from './events';

const FILE = '/work/app/.ava/design/canvas.json';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  forgetActivity();
});
afterEach(() => vi.useRealTimers());

describe('authorColor', () => {
  it('is stable per author, whatever the case, and one of the theme tokens', () => {
    expect(authorColor('Claude')).toBe(authorColor('claude'));
    expect(authorColor('Claude')).toBe(authorColor('Claude'));
    expect(authorColor('Claude')).toMatch(/^var\(--color-[a-z0-9-]+\)$/);
  });

  it('spreads authors over several colours', () => {
    const colours = new Set(['Claude', 'Codex', 'Cursor', 'Kilo', 'Gemini', 'Hermes', 'Aider'].map(authorColor));
    expect(colours.size).toBeGreaterThan(2);
  });
});

describe('rootOfFile', () => {
  it('reads the canvas file of a folder', () => {
    expect(rootOfFile('/u/ava/sessions/shop/feat-x/.ava/design/canvas.json')).toBe('/u/ava/sessions/shop/feat-x');
    expect(rootOfFile('/u/shop/design/app.design.json')).toBeNull();
  });
});

describe('recordActivity', () => {
  it('marks the touched nodes and the root for five seconds', () => {
    recordActivity(FILE, 'Claude', ['a', 'b']);
    expect([...getTouched(FILE).keys()]).toEqual(['a', 'b']);
    expect(getTouched(FILE).get('a')?.author).toBe('Claude');
    expect(getActivity('/work/app')?.author).toBe('Claude');
    vi.advanceTimersByTime(ACTIVITY_MS - 1);
    expect(getActivity('/work/app')).not.toBeNull();
    expect(getTouched(FILE).size).toBe(2);
    vi.advanceTimersByTime(2);
    expect(getActivity('/work/app')).toBeNull();
    expect(getTouched(FILE).size).toBe(0);
  });

  it('a later batch renews a node and keeps the older ones until they expire', () => {
    recordActivity(FILE, 'Claude', ['a']);
    vi.advanceTimersByTime(3000);
    recordActivity(FILE, 'Codex', ['a', 'b']);
    vi.advanceTimersByTime(3000);
    expect(getTouched(FILE).get('a')?.author).toBe('Codex');
    expect(getActivity('/work/app')?.author).toBe('Codex');
  });

  it('flashes only for a short while', () => {
    recordActivity(FILE, 'Claude', ['a']);
    const at = getTouched(FILE).get('a')?.at ?? 0;
    expect(Date.now() - at).toBeLessThan(FLASH_MS);
    expect(FLASH_MS).toBeLessThan(ACTIVITY_MS);
  });

  it('forgets files that went quiet when another batch lands', () => {
    recordActivity('/old/.ava/design/canvas.json', 'Claude', ['x']);
    vi.advanceTimersByTime(ACTIVITY_MS + 10);
    recordActivity(FILE, 'Claude', ['a']);
    expect(hasActivity('/old/.ava/design/canvas.json')).toBe(false);
    expect(hasActivity(FILE)).toBe(true);
  });

  it('does not see other roots', () => {
    recordActivity(FILE, 'Claude', ['a']);
    expect(getActivity('/work/other')).toBeNull();
  });

  it('sees any of several roots: a project folder and its repositories', () => {
    recordActivity('/work/app/web/.ava/design/canvas.json', 'Claude', ['a']);
    expect(getActivity(['/work/app', '/work/app/web'])?.author).toBe('Claude');
    expect(getActivity(['/work/app', '/work/app/api'])).toBeNull();
  });
});

describe('ingestState', () => {
  const state = (author: string | null): DesignChanged => ({ file: FILE, author, touched: ['n1'] });

  it('ignores you, the disk and files nobody changed', () => {
    for (const author of ['you', 'on disk', null]) ingestState(state(author));
    expect(getTouched(FILE).size).toBe(0);
  });

  it('records an agent', () => {
    ingestState(state('Claude'));
    expect(getTouched(FILE).has('n1')).toBe(true);
  });
});
