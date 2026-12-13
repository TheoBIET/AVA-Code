import type { Ask, AskQuestion, AskReply } from './api';

/*
 * The asks' pure logic, apart from the card (`InboxView`) so the tests run it without Tauri: what the user has picked
 * so far in a questionnaire, the reply it makes, and how an ask reads in a row and in a toast.
 */

/** A questionnaire being answered: the options picked and the "Other…" text per question id, and the note. */
export type AskDraft = { choices: Record<string, string[]>; other: Record<string, string>; note: string };

export function emptyDraft(): AskDraft {
  return { choices: {}, other: {}, note: '' };
}

/**
 * A click on an option. A single-choice question picks it (and drops "Other…"), a second click clears it; a multiple
 * one toggles it.
 */
export function toggleChoice(draft: AskDraft, q: AskQuestion, label: string): AskDraft {
  const current = draft.choices[q.id] ?? [];
  if (q.multiple) {
    const next = current.includes(label) ? current.filter((c) => c !== label) : [...current, label];
    return { ...draft, choices: { ...draft.choices, [q.id]: next } };
  }
  const next = current.includes(label) ? [] : [label];
  return { ...draft, choices: { ...draft.choices, [q.id]: next }, other: { ...draft.other, [q.id]: '' } };
}

/** The "Other…" text. On a single-choice question a non-blank text replaces the option picked. */
export function setOther(draft: AskDraft, q: AskQuestion, text: string): AskDraft {
  const other = { ...draft.other, [q.id]: text };
  if (q.multiple || !text.trim()) return { ...draft, other };
  return { ...draft, other, choices: { ...draft.choices, [q.id]: [] } };
}

// ---- The drafts, per ask --------------------------------------------------------------------------------------------

/**
 * What the user has written so far, per ask: a questionnaire's answers and note, a review's note. Moving through the
 * inbox, closing the review bar or leaving the view keeps it, until the ask is sent or skipped (from its card, its bar
 * or its row).
 */
const drafts = new Map<string, AskDraft>();

export function draftOf(askId: string): AskDraft {
  return drafts.get(askId) ?? emptyDraft();
}

export function keepDraft(askId: string, draft: AskDraft): void {
  drafts.set(askId, draft);
}

export function dropDraft(askId: string): void {
  drafts.delete(askId);
}

export function setNote(draft: AskDraft, note: string): AskDraft {
  return { ...draft, note };
}

/** An option picked, or an "Other…" written. */
export function isAnswered(draft: AskDraft, q: AskQuestion): boolean {
  return (draft.choices[q.id] ?? []).length > 0 || (draft.other[q.id] ?? '').trim() !== '';
}

/** A questionnaire goes with one answer or a note; a review is sent from the review bar, not from a draft. */
export function canSend(ask: Ask, draft: AskDraft): boolean {
  if (ask.body.kind !== 'questionnaire') return false;
  return draft.note.trim() !== '' || ask.body.questions.some((q) => isAnswered(draft, q));
}

/** The reply to send: every question, the unanswered ones with no choices; blank `other` and `note` left out. */
export function replyOf(ask: Ask, draft: AskDraft): AskReply {
  const questions = ask.body.kind === 'questionnaire' ? ask.body.questions : [];
  const answers = questions.map((q) => {
    const other = (draft.other[q.id] ?? '').trim();
    return { question: q.id, choices: draft.choices[q.id] ?? [], ...(other ? { other } : {}) };
  });
  const note = draft.note.trim();
  return { kind: 'questionnaire', answers, ...(note ? { note } : {}) };
}

/**
 * An open ask in a row: "3 questions", or "Review · Checkout · 3 variants". A review names its sections with
 * `sectionName` (the canvas as it is now), else with the names it carried when it was made, else counts them.
 */
export function askSummary(ask: Ask, sectionName?: (id: string) => string): string {
  if (ask.body.kind === 'questionnaire') {
    const n = ask.body.questions.length;
    return `${n} question${n === 1 ? '' : 's'}`;
  }
  const { sections, sectionNames } = ask.body;
  const names = sectionName ? sections.map(sectionName) : (sectionNames ?? []);
  const named = names.filter((n) => n.trim() !== '');
  if (named.length > 0) return `Review · ${named.join(', ')}`;
  return `Review of ${sections.length} section${sections.length === 1 ? '' : 's'}`;
}

/** The asker's branch, or none: an ask made outside a git repository carries an empty one. */
export function askBranch(ask: Ask): string | null {
  const branch = ask.branch?.trim();
  return branch || null;
}

/** Where an answer goes, for the toast after Send: `agent` is the agent's name. */
export function deliveryNote(ask: Ask, agent: string): string {
  if (ask.returnedAt === undefined) return `${agent} has it.`;
  if (ask.terminal) return `AVA types it into ${agent}’s terminal when its turn ends.`;
  return `${agent} reads it when it asks AVA.`;
}
