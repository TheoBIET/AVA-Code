import type { Breakpoint } from './api';

/** The expression under the pointer: a name and what it is reached through (`cart.total.amount`). */
export function expressionAt(text: string, offset: number): { from: number; to: number; expression: string } | null {
  const word = /[\w$]/;
  if (!word.test(text[offset] ?? '')) return null;
  let to = offset;
  while (to < text.length && word.test(text[to] ?? '')) to += 1;
  let from = offset;
  while (from > 0 && /[\w$.]/.test(text[from - 1] ?? '')) from -= 1;
  while (text[from] === '.') from += 1;
  const expression = text.slice(from, to);
  if (!expression || /^\d/.test(expression)) return null;
  return { from, to, expression };
}

/** A breakpoint in a few words, for its tooltip. */
export function describe(b: Breakpoint): string {
  if (b.logMessage) return `Logpoint: ${b.logMessage}`;
  if (b.condition) return `Breakpoint if ${b.condition}`;
  if (b.hitCondition) return `Breakpoint, hit count ${b.hitCondition}`;
  return 'Breakpoint';
}
