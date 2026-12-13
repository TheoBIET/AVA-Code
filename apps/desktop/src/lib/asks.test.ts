import { describe, expect, it } from 'vitest';

import type { Ask, AskQuestion } from './api';
import {
  askBranch,
  askSummary,
  canSend,
  deliveryNote,
  draftOf,
  dropDraft,
  emptyDraft,
  isAnswered,
  keepDraft,
  questionnaireRefusal,
  replyOf,
  setNote,
  setOther,
  toggleChoice,
} from './asks';
import { sampleAsks } from './sampleData';

function q(id: string, labels: string[], multiple = false): AskQuestion {
  return { id, text: `Question ${id}?`, options: labels.map((label) => ({ label })), multiple };
}

function sample(id: string): Ask {
  const ask = sampleAsks().find((a) => a.id === id);
  if (!ask) throw new Error(`no sample ask ${id}`);
  return ask;
}
const refunds = () => sample('ask-refunds');
const checkout = () => sample('ask-checkout');

function questionsOf(ask: Ask): [AskQuestion, AskQuestion, AskQuestion] {
  if (ask.body.kind !== 'questionnaire') throw new Error('a questionnaire');
  const [a, b, c] = ask.body.questions;
  if (!a || !b || !c) throw new Error('three questions');
  return [a, b, c];
}

describe('drafts', () => {
  it('a single-choice question takes one option or other, a multiple one several and other', () => {
    const single = q('to', ['Original card', 'Store credit']);
    let d = toggleChoice(emptyDraft(), single, 'Store credit');
    expect(d.choices.to).toEqual(['Store credit']);
    d = setOther(d, single, 'Half and half');
    expect(d.choices.to).toEqual([]);
    expect(d.other.to).toBe('Half and half');
    d = toggleChoice(d, single, 'Original card');
    expect(d.choices.to).toEqual(['Original card']);
    expect(d.other.to ?? '').toBe('');
    // A second click clears it.
    expect(toggleChoice(d, single, 'Original card').choices.to).toEqual([]);
    const multi = q('notify', ['Customer', 'Support'], true);
    d = toggleChoice(toggleChoice(emptyDraft(), multi, 'Customer'), multi, 'Support');
    expect(d.choices.notify).toEqual(['Customer', 'Support']);
    d = setOther(d, multi, 'Legal');
    expect(d.choices.notify).toEqual(['Customer', 'Support']);
    expect(toggleChoice(d, multi, 'Customer').choices.notify).toEqual(['Support']);
  });

  it('does not mutate the draft it is given', () => {
    const single = q('to', ['A', 'B']);
    const before = emptyDraft();
    toggleChoice(before, single, 'A');
    setOther(before, single, 'x');
    setNote(before, 'n');
    expect(before).toEqual(emptyDraft());
  });

  it('a blank other keeps the choice', () => {
    const single = q('to', ['A', 'B']);
    const d = setOther(toggleChoice(emptyDraft(), single, 'A'), single, '   ');
    expect(d.choices.to).toEqual(['A']);
    expect(isAnswered(d, single)).toBe(true);
  });

  it('isAnswered counts a choice or a non-blank other', () => {
    const single = q('to', ['A', 'B']);
    expect(isAnswered(emptyDraft(), single)).toBe(false);
    expect(isAnswered(setOther(emptyDraft(), single, 'Mine'), single)).toBe(true);
    expect(isAnswered(setOther(emptyDraft(), single, ' '), single)).toBe(false);
  });

  it('canSend needs one answer or a note', () => {
    const ask = refunds();
    expect(canSend(ask, emptyDraft())).toBe(false);
    expect(canSend(ask, setNote(emptyDraft(), '  '))).toBe(false);
    expect(canSend(ask, setNote(emptyDraft(), 'Ask Finance'))).toBe(true);
    expect(canSend(ask, toggleChoice(emptyDraft(), questionsOf(ask)[0], 'Store credit'))).toBe(true);
    // A review is sent from the review bar, whatever the draft holds.
    expect(canSend(checkout(), setNote(emptyDraft(), 'x'))).toBe(false);
  });

  it('replyOf sends every question, unanswered ones empty, blanks left out', () => {
    const ask = refunds();
    const [to, shipping] = questionsOf(ask);
    let d = toggleChoice(emptyDraft(), to, 'Store credit');
    d = setOther(d, shipping, '  Pro rata, capped  ');
    expect(replyOf(ask, d)).toEqual({
      kind: 'questionnaire',
      answers: [
        { question: 'to', choices: ['Store credit'] },
        { question: 'shipping', choices: [], other: 'Pro rata, capped' },
        { question: 'notify', choices: [] },
      ],
    });
    expect(replyOf(ask, setNote(d, ' Talk to Finance ')).note).toBe('Talk to Finance');
    expect('note' in replyOf(ask, setNote(d, '  '))).toBe(false);
  });
});

describe('the drafts kept per ask', () => {
  it('keeps a draft until it is dropped, then starts empty again', () => {
    const [to] = questionsOf(refunds());
    expect(draftOf('ask-x')).toEqual(emptyDraft());
    const d = setNote(toggleChoice(emptyDraft(), to, 'Store credit'), 'Ask Finance');
    keepDraft('ask-x', d);
    expect(draftOf('ask-x')).toEqual(d);
    // Another ask's draft is its own.
    expect(draftOf('ask-y')).toEqual(emptyDraft());
    dropDraft('ask-x');
    expect(draftOf('ask-x')).toEqual(emptyDraft());
  });
});

describe('askSummary', () => {
  it('counts the questions or names the review sections', () => {
    expect(askSummary(refunds())).toBe('3 questions');
    expect(askSummary(checkout(), () => 'Checkout · 3 variants')).toBe('Review · Checkout · 3 variants');
  });

  it('falls back to the names the ask carries, then to a count', () => {
    const ask = checkout();
    if (ask.body.kind !== 'review') throw new Error('a review');
    expect(askSummary(ask)).toBe('Review · Checkout · 3 variants');
    const bare: Ask = { ...ask, body: { ...ask.body, sectionNames: undefined } };
    expect(askSummary(bare)).toBe('Review of 1 section');
    const two: Ask = { ...ask, body: { ...ask.body, sections: ['a', 'b'], sectionNames: ['One', 'Two'] } };
    expect(askSummary(two)).toBe('Review · One, Two');
  });

  it('says one question in the singular', () => {
    const ask = refunds();
    if (ask.body.kind !== 'questionnaire') throw new Error('a questionnaire');
    expect(askSummary({ ...ask, body: { ...ask.body, questions: ask.body.questions.slice(0, 1) } })).toBe('1 question');
  });
});

describe('deliveryNote', () => {
  it('says where the answer goes', () => {
    const open: Ask = { ...refunds(), returnedAt: undefined, terminal: undefined };
    expect(deliveryNote(open, 'Claude Code')).toBe('Claude Code has it.');
    const typed: Ask = { ...open, returnedAt: 1, terminal: 'ab12cd34-5' };
    expect(deliveryNote(typed, 'Claude Code')).toBe('AVA types it into Claude Code’s terminal when its turn ends.');
    const read: Ask = { ...open, returnedAt: 1 };
    expect(deliveryNote(read, 'Claude Code')).toBe('Claude Code reads it when it asks AVA.');
  });
});

describe('askBranch', () => {
  it('names the branch, an empty one as none', () => {
    expect(askBranch(refunds())).toBe('partial-refunds');
    expect(askBranch({ ...refunds(), branch: '' })).toBeNull();
    expect(askBranch({ ...refunds(), branch: '  ' })).toBeNull();
    expect(askBranch({ ...refunds(), branch: undefined })).toBeNull();
  });
});

describe('questionnaireRefusal (the browser backend’s check, as Rust settles a questionnaire)', () => {
  const reply = (answers: { question: string; choices: string[]; other?: string }[], note?: string) => ({
    kind: 'questionnaire' as const,
    answers,
    ...(note === undefined ? {} : { note }),
  });

  it('takes one option or an answer of one’s own per single-choice question, several on a multiple one', () => {
    const ask = refunds();
    expect(questionnaireRefusal(ask, reply([{ question: 'to', choices: ['Store credit'] }]))).toBeNull();
    expect(questionnaireRefusal(ask, reply([{ question: 'to', choices: [], other: 'Half and half' }]))).toBeNull();
    expect(
      questionnaireRefusal(
        ask,
        reply([{ question: 'notify', choices: ['Customer, by email', 'Support, in Slack'], other: 'Legal' }]),
      ),
    ).toBeNull();
    expect(questionnaireRefusal(ask, reply([{ question: 'to', choices: ['Original card', 'Store credit'] }]))).toBe(
      '"Where does a partial refund go?" takes one option or an answer of your own, not both or several.',
    );
    expect(questionnaireRefusal(ask, reply([{ question: 'to', choices: ['Store credit'], other: 'Cash' }]))).toBe(
      '"Where does a partial refund go?" takes one option or an answer of your own, not both or several.',
    );
  });

  it('needs an answer or a note, with Rust’s sentences', () => {
    const ask = refunds();
    const none = reply([{ question: 'to', choices: [], other: '  ' }]);
    expect(questionnaireRefusal(ask, none)).toBe('Give at least one answer or write a note before sending.');
    expect(questionnaireRefusal(ask, reply([], 'Ask Finance'))).toBeNull();
    expect(questionnaireRefusal(ask, reply([{ question: 'nope', choices: [] }]))).toBe(
      '"nope" isn\'t a question of this ask.',
    );
    expect(questionnaireRefusal(ask, reply([{ question: 'to', choices: ['Cash'] }]))).toBe(
      '"Cash" isn\'t an option of "Where does a partial refund go?": pick one of its labels.',
    );
    expect(questionnaireRefusal(ask, { kind: 'review', comments: [] })).toBe(
      "This reply doesn't fit this ask: a questionnaire takes answers, a review takes comments.",
    );
  });
});
