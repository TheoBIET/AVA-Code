import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { describePrecheck, describeTrigger, nextAfter, parseTemplate, runDuration, whenLabel } from './automations';

/** Saturday 12 December 2026, 10:00 local time. */
const saturday = new Date(2026, 11, 12, 10, 0);

describe('nextAfter', () => {
  it('finds the next daily time, strictly after', () => {
    expect(nextAfter({ kind: 'daily', at: '03:00' }, saturday)).toEqual(new Date(2026, 11, 13, 3, 0));
    expect(nextAfter({ kind: 'daily', at: '10:30' }, saturday)).toEqual(new Date(2026, 11, 12, 10, 30));
    expect(nextAfter({ kind: 'daily', at: '10:00' }, saturday)).toEqual(new Date(2026, 11, 13, 10, 0));
    expect(nextAfter({ kind: 'daily', at: '3am' }, saturday)).toBeNull();
  });

  it('counts weekdays from Monday, as the backend does', () => {
    expect(nextAfter({ kind: 'weekly', at: '07:30', days: [0, 1, 2, 3, 4] }, saturday)).toEqual(
      new Date(2026, 11, 14, 7, 30),
    );
    expect(nextAfter({ kind: 'weekly', at: '09:00', days: [5] }, saturday)).toEqual(new Date(2026, 11, 19, 9, 0));
    expect(nextAfter({ kind: 'weekly', at: '09:00', days: [] }, saturday)).toBeNull();
  });

  it('adds hours, and has nothing for board events', () => {
    expect(nextAfter({ kind: 'every', hours: 6 }, saturday)).toEqual(new Date(2026, 11, 12, 16, 0));
    expect(nextAfter({ kind: 'pullRequest' }, saturday)).toBeNull();
  });
});

describe('words', () => {
  it('describes triggers', () => {
    expect(describeTrigger({ kind: 'weekly', at: '07:30', days: [4, 0, 1, 2, 3] })).toBe('Weekdays at 07:30');
    expect(describeTrigger({ kind: 'weekly', at: '16:00', days: [4] })).toBe('Fri at 16:00');
    expect(describeTrigger({ kind: 'taskEnters', status: 'inReview' })).toBe('When a task enters In review');
    expect(describeTrigger({ kind: 'taskCreated', tag: 'bug' })).toBe('When a task tagged “bug” is created');
    expect(describeTrigger({ kind: 'every', hours: 1 })).toBe('Every hour');
  });

  it('says when, and for how long', () => {
    const now = saturday.getTime();
    expect(whenLabel(now + 20 * 60_000, now)).toBe('in 20 min');
    expect(whenLabel(new Date(2026, 11, 13, 3, 0).getTime(), now)).toBe('tomorrow at 03:00');
    expect(runDuration({ startedAt: now - 5 * 60_000, endedAt: null }, now)).toBe('5m');
    expect(runDuration({ startedAt: null, endedAt: null }, now)).toBeNull();
  });
});

describe('automation templates', () => {
  const dir = fileURLToPath(new URL('../../src-tauri/resources/automation-templates/', import.meta.url));
  const files = readdirSync(dir).filter((f) => f.endsWith('.md'));

  it('reads every template file as the backend does', () => {
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const file of files) {
      const template = parseTemplate(file.replace(/\.md$/, ''), readFileSync(dir + file, 'utf8'));
      expect(template, file).not.toBeNull();
      expect(template?.prompt).toContain('{{project.name}}');
      expect(template?.summary).not.toBe('');
      expect(nextAfter(template?.trigger ?? { kind: 'manual' }, saturday), file).not.toBeNull();
    }
    const triage = parseTemplate('issue-triage', readFileSync(`${dir}issue-triage.md`, 'utf8'));
    expect(triage?.precheck).toEqual({ kind: 'newIssues' });
    expect(describePrecheck(triage?.precheck)).toBe('skips without new issues');
    expect(describePrecheck({ kind: 'none' })).toBeNull();
  });

  it('refuses a file without front matter or trigger', () => {
    expect(parseTemplate('x', 'Just a prompt.')).toBeNull();
    expect(parseTemplate('x', '---\nname: X\n---\nDo it.')).toBeNull();
    expect(parseTemplate('x', '---\nname: X: Y\ntrigger: {"kind": "manual"}\nretries: 2\n---\nDo it.')).toMatchObject({
      name: 'X: Y',
      retries: 2,
      place: 'project',
      precheck: { kind: 'none' },
    });
  });
});
