import { describe, expect, it, test } from 'vitest';

import type { Ask, InboxItem, WorkflowColumn } from './api';
import {
  arrivals,
  askIdOf,
  backLabel,
  chatQuestions,
  decisionOf,
  DECIDE,
  dismissAction,
  COUNT_FYI_KEY,
  countOf,
  DEFAULT_LEVELS,
  filterKey,
  filterKinds,
  KINDS,
  KIND_LABELS,
  groupItems,
  kindCounts,
  levelsOf,
  parseFilter,
  tiersOf,
  withLevel,
  headline,
  mergeItems,
  nextStatus,
  notificationOf,
  itemAfter,
  projectOfFolder,
  rowSummary,
  snoozeUntil,
  stepTo,
  summaryOf,
} from './inboxItems';
import { sampleAsks } from './sampleData';

function item(id: string, fields: Partial<InboxItem> = {}): InboxItem {
  return {
    id,
    kind: 'question',
    projectId: 'store',
    at: 0,
    taskId: null,
    taskKey: null,
    taskTitle: null,
    who: null,
    summary: '',
    folder: null,
    url: null,
    messageId: null,
    snoozedUntil: null,
    ...fields,
  };
}

const projects = [
  { id: 'store', name: 'Halden Store', path: '/dev/halden-store' },
  { id: 'tide', name: 'Tidewater', path: '/dev/tidewater' },
];

describe('groupItems', () => {
  const items = [
    item('a', { projectId: 'tide', kind: 'review', at: 30 }),
    item('b', { projectId: 'store', kind: 'question', at: 20 }),
    item('c', { projectId: 'tide', kind: 'question', at: 10 }),
  ];

  it('groups by project, the newest project first, items newest first', () => {
    const groups = groupItems(items, 'project', projects);
    expect(groups.map((g) => g.label)).toEqual(['Tidewater', 'Halden Store']);
    expect(groups[0]?.items.map((i) => i.id)).toEqual(['a', 'c']);
  });

  it('groups by kind in the fixed order: questions before reviews', () => {
    const groups = groupItems(items, 'kind', projects);
    expect(groups.map((g) => g.key)).toEqual(['question', 'review']);
    expect(groups[0]?.items.map((i) => i.id)).toEqual(['b', 'c']);
  });
});

describe('snoozeUntil', () => {
  // A Wednesday.
  const wednesday = (hour: number) => new Date(2026, 11, 9, hour, 15);

  it('puts "later today" three hours ahead', () => {
    expect(new Date(snoozeUntil('laterToday', wednesday(10))).getHours()).toBe(13);
  });

  it('moves "later today" to tomorrow morning in the evening', () => {
    const at = new Date(snoozeUntil('laterToday', wednesday(19)));
    expect([at.getDate(), at.getHours(), at.getMinutes()]).toEqual([10, 9, 0]);
  });

  it('brings "tomorrow" back at nine', () => {
    const at = new Date(snoozeUntil('tomorrow', wednesday(23)));
    expect([at.getDate(), at.getHours()]).toEqual([10, 9]);
  });

  it('brings "next week" back on Monday, the Monday after on a Monday', () => {
    expect(new Date(snoozeUntil('nextWeek', wednesday(10))).getDate()).toBe(14);
    expect(new Date(snoozeUntil('nextWeek', new Date(2026, 11, 14, 8))).getDate()).toBe(21);
  });
});

describe('backLabel', () => {
  const now = new Date(2026, 11, 9, 10, 0);
  it('says today, tomorrow, or the date', () => {
    expect(backLabel(new Date(2026, 11, 9, 14, 30).getTime(), now)).toBe('today at 14:30');
    expect(backLabel(new Date(2026, 11, 10, 9, 0).getTime(), now)).toBe('tomorrow at 09:00');
    expect(backLabel(new Date(2026, 11, 14, 9, 0).getTime(), now)).toMatch(/^Mon,? 14 Dec at 09:00$/);
  });
});

describe('notifications', () => {
  it('announces only what was not there', () => {
    const fresh = arrivals(new Set(['a']), [item('a'), item('b')]);
    expect(fresh.map((i) => i.id)).toEqual(['b']);
  });

  it('says one item in full and counts several', () => {
    const asking = item('q', {
      who: { name: 'Codex', memberId: null, botId: null, runtime: 'codex' },
      summary: 'Codex asks to run pnpm db:migrate',
      taskKey: 'STO-7',
    });
    expect(notificationOf([asking], projects)).toEqual({
      title: 'Codex needs you',
      body: 'Codex asks to run pnpm db:migrate\nHalden Store · STO-7',
    });
    expect(notificationOf([asking, item('r', { kind: 'review', taskKey: 'TID-2' })], projects)?.title).toBe(
      '2 things need you',
    );
    expect(notificationOf([], projects)).toBeNull();
  });

  it('writes a headline per kind', () => {
    const who = { name: 'Payments Specialist', memberId: 'm', botId: 'b', runtime: null };
    expect(headline(item('x', { kind: 'blocker', who }))).toBe('Payments Specialist is blocked');
    expect(headline(item('x', { kind: 'mention', who, messageId: 'msg' }))).toBe('Payments Specialist wrote to you');
    expect(headline(item('x', { kind: 'review', taskKey: 'STO-6' }))).toBe('STO-6 is ready for review');
  });
});

describe('Decide on a review', () => {
  it('moves the task forward', () => {
    expect(nextStatus(null, 'inReview', true)).toBe('waitingForMerge');
    expect(nextStatus(null, 'inReview', false)).toBe('done');
    expect(nextStatus(null, 'waitingForMerge', true)).toBe('done');
    expect(nextStatus(null, 'inProgress', true)).toBe('inReview');
    expect(nextStatus(null, 'inTesting', false)).toBe('inReview');
    expect(nextStatus(null, 'done', true)).toBeNull();
    // A board with columns of its own: after its review, the next column; work goes to its first review column.
    const workflow: WorkflowColumn[] = [
      { id: 'todo', name: 'Todo', category: 'todo' },
      { id: 'doing', name: 'Doing', category: 'started' },
      { id: 'codeReview', name: 'Code review', category: 'review' },
      { id: 'staging', name: 'Staging', category: 'review' },
      { id: 'shipped', name: 'Shipped', category: 'done' },
    ];
    expect(nextStatus({ workflow }, 'doing', true)).toBe('codeReview');
    expect(nextStatus({ workflow }, 'codeReview', true)).toBe('staging');
    expect(nextStatus({ workflow }, 'staging', true)).toBe('shipped');
    expect(nextStatus({ workflow }, 'codeReview', false)).toBe('shipped');
  });
});

describe('the list', () => {
  it('steps within its ends', () => {
    expect(stepTo(-1, 1, 3)).toBe(0);
    expect(stepTo(-1, -1, 3)).toBe(2);
    expect(stepTo(2, 1, 3)).toBe(2);
    expect(stepTo(0, -1, 3)).toBe(0);
    expect(stepTo(0, 1, 0)).toBe(-1);
  });

  it('merges sources newest first, each item once', () => {
    const merged = mergeItems(
      [item('a', { at: 1 }), item('b', { at: 3 })],
      [item('a', { at: 1 }), item('c', { at: 2 })],
    );
    expect(merged.map((i) => i.id)).toEqual(['b', 'c', 'a']);
  });
});

describe('chat questions', () => {
  it('finds the project of a folder: a session, the folder itself, or the sessions folder', () => {
    const sessions = (id: string) => (id === 'tide' ? ['/elsewhere/offline'] : []);
    expect(projectOfFolder('/elsewhere/offline/app', projects, sessions)).toBe('tide');
    expect(projectOfFolder('/dev/halden-store/web', projects, sessions)).toBe('store');
    expect(projectOfFolder('/Users/j/ava/sessions/halden-store/refunds', projects, sessions)).toBe('store');
    expect(projectOfFolder('/tmp/x', projects, sessions)).toBeNull();
  });

  it('makes an item of a chat that asks, keeping its first time', () => {
    const states = new Map([
      ['/dev/halden-store', { working: false, news: false, asking: 'claude' as const }],
      ['/dev/tidewater', { working: true, news: false }],
    ]);
    const first = chatQuestions(states, projects, () => [], 1000);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ id: 'chat:/dev/halden-store', projectId: 'store', at: 1000 });
    expect(chatQuestions(states, projects, () => [], 5000)[0]?.at).toBe(1000);
  });
});

describe('asks in the inbox', () => {
  const sample = (id: string): Ask => {
    const ask = sampleAsks().find((a) => a.id === id);
    if (!ask) throw new Error(`no sample ask ${id}`);
    return ask;
  };
  const refunds = sample('ask-refunds');
  const review = sample('ask-checkout');
  const asked = (ask: Ask) =>
    item(`ask:${ask.id}`, {
      kind: 'ask',
      ask,
      who: {
        name: ask.agent === 'codex' ? 'Codex' : 'Claude Code',
        memberId: null,
        botId: null,
        runtime: ask.agent ?? null,
      },
    });

  it('asks come first and a review decides by opening it', () => {
    expect(KINDS[0]).toBe('ask');
    expect(KIND_LABELS.ask).toBe('Asks');
    expect(DECIDE.ask).toEqual({ label: 'Answer', detail: 'Answer the agent’s questions' });
    expect(decisionOf(asked(review)).label).toBe('Open review');
    expect(decisionOf(asked(review)).detail).toBe('Review the sections in the Design view');
    expect(decisionOf(asked(refunds)).label).toBe('Answer');
    expect(decisionOf(item('q', { kind: 'question' }))).toEqual(DECIDE.question);
    expect(headline(asked(refunds))).toBe('Codex asks: Partial refunds: three calls before I write the migration');
  });

  it('groups asks first when grouped by kind', () => {
    const groups = groupItems([item('q', { kind: 'question' }), asked(refunds)], 'kind', []);
    expect(groups.map((g) => g.kind)).toEqual(['ask', 'question']);
  });

  const questionnaireItem = asked(refunds);
  const mentionItem = item('message:m1', { kind: 'mention' });
  const chatItem = item('chat:/dev/halden-store', { kind: 'question' });

  test('an ask item dismisses as a skip', () => {
    expect(dismissAction(questionnaireItem)).toBe('skip');
    expect(dismissAction(asked(review))).toBe('skip');
    expect(dismissAction(mentionItem)).toBe('dismiss');
    expect(dismissAction(item('review:t1', { kind: 'review' }))).toBe('dismiss');
    expect(dismissAction(chatItem)).toBe('none');
  });

  test('askIdOf: the ask an item is about, by its ask or by its id', () => {
    expect(askIdOf(questionnaireItem)).toBe(questionnaireItem.ask?.id);
    expect(askIdOf(item('ask:ask-gone', { kind: 'ask' }))).toBe('ask-gone');
  });

  it('an ask reads by its own summary, the others by the backend’s', () => {
    const plain = { ...asked(review), summary: 'Review of 1 section' };
    expect(summaryOf(plain)).toBe('Review · Checkout · 3 variants');
    expect(summaryOf({ ...questionnaireItem, summary: 'something else' })).toBe('3 questions');
    expect(summaryOf(item('x', { kind: 'mention', summary: 'Jules mentioned you' }))).toBe('Jules mentioned you');
    expect(summaryOf(item('x', { kind: 'ask', summary: 'An ask', ask: null }))).toBe('An ask');
  });

  it('an ask’s row names the ask, so two asks on one task read apart', () => {
    expect(rowSummary(questionnaireItem)).toBe(
      'Partial refunds: three calls before I write the migration · 3 questions',
    );
    const titled = { ...review, title: 'Which checkout?' };
    expect(rowSummary(asked(titled))).toBe('Which checkout? · Review · Checkout · 3 variants');
    // A review titled as by default ("Review <sections>") says its sections once.
    const plain = { ...review, title: 'Review Checkout · 3 variants' };
    expect(rowSummary(asked(plain))).toBe('Review · Checkout · 3 variants');
    expect(rowSummary(item('x', { kind: 'mention', summary: 'Jules mentioned you' }))).toBe('Jules mentioned you');
  });

  it('a notification for an ask says its own summary', () => {
    const plain = { ...asked(review), summary: 'Review of 1 section', projectId: 'store' };
    expect(notificationOf([plain], projects)?.body).toBe('Review · Checkout · 3 variants\nHalden Store');
  });
});

describe('itemAfter', () => {
  const rows = [item('a'), item('b'), item('c')];
  test('the row after the one sent, else the one before, else none', () => {
    expect(itemAfter(rows, 'a')).toBe('b');
    expect(itemAfter(rows, 'c')).toBe('b');
    expect(itemAfter([item('a')], 'a')).toBeNull();
    expect(itemAfter(rows, 'gone')).toBe('a');
    expect(itemAfter([], 'gone')).toBeNull();
  });
});

describe('tiers, filters and levels', () => {
  const items = [
    item('a', { kind: 'ask' }),
    item('c1', { kind: 'ciFailed' }),
    item('q', { kind: 'question' }),
    item('i', { kind: 'ciInfra' }),
    item('c2', { kind: 'ciFailed' }),
    item('m', { kind: 'mention' }),
  ];

  it('puts what needs you on top and the news below', () => {
    const { needs, fyi } = tiersOf(items, DEFAULT_LEVELS);
    expect(needs.map((i) => i.id)).toEqual(['a', 'q', 'm']);
    expect(fyi.map((i) => i.id)).toEqual(['c1', 'i', 'c2']);
    // The counts leave the FYI out unless chosen.
    expect(countOf(items, DEFAULT_LEVELS, false)).toBe(3);
    expect(countOf(items, DEFAULT_LEVELS, true)).toBe(6);
    expect(COUNT_FYI_KEY).toBe('inbox.countFyi');
  });

  it('reads the levels from settings.json and saves only what differs', () => {
    const levels = levelsOf({ ciFailed: 'shown', mention: 'hidden', review: 'loud', nope: 'quiet' });
    expect(levels.ciFailed).toBe('shown');
    expect(levels.mention).toBe('hidden');
    expect(levels.review).toBe('shown');
    expect(levelsOf('junk')).toEqual(DEFAULT_LEVELS);
    const { needs, fyi } = tiersOf(items, levels);
    expect(needs.map((i) => i.id)).toEqual(['a', 'c1', 'q', 'c2']);
    expect(fyi.map((i) => i.id)).toEqual(['i']);
    expect(countOf(items, levels, true)).toBe(5);
    expect(withLevel({ mention: 'hidden' }, 'ciFailed', 'shown')).toEqual({ mention: 'hidden', ciFailed: 'shown' });
    expect(withLevel({ ciFailed: 'shown' }, 'ciFailed', 'quiet')).toBeNull();
    // Every kind has a default level, a label and a decision.
    for (const kind of KINDS) {
      expect(DEFAULT_LEVELS[kind]).toBeDefined();
      expect(KIND_LABELS[kind]).toBeTruthy();
      expect(DECIDE[kind].label).toBeTruthy();
    }
  });

  it('counts the kinds for the chips and filters by them', () => {
    expect(kindCounts(items)).toEqual([
      { kind: 'ask', count: 1 },
      { kind: 'question', count: 1 },
      { kind: 'mention', count: 1 },
      { kind: 'ciFailed', count: 2 },
      { kind: 'ciInfra', count: 1 },
    ]);
    expect(filterKinds(items, []).length).toBe(6);
    expect(filterKinds(items, ['ciFailed', 'ask']).map((i) => i.id)).toEqual(['a', 'c1', 'c2']);
    expect(filterKey(null)).toBe('ava.inbox.filter.home');
    expect(filterKey('p1')).toBe('ava.inbox.filter.p1');
    expect(parseFilter('["ciFailed","gone","ask"]')).toEqual(['ask', 'ciFailed']);
    expect(parseFilter('{')).toEqual([]);
    expect(parseFilter(null)).toEqual([]);
  });

  it('never offers an agent a fix for CI that could not run', () => {
    const outage = item('ci-infra:p:billing:1', { kind: 'ciInfra', taskTitle: 'CI could not run on 2 pull requests' });
    expect(decisionOf(outage).label).toBe('Seen');
    expect(headline(outage)).toBe('CI could not run on 2 pull requests');
  });
});
