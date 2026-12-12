import { resolveValue, type TokenSet } from './tokens';
import type { Doc, Mode } from './types';

/** Families that are never fetched: CSS generics and the system stacks. */
const GENERIC = new Set([
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'ui-rounded',
  'system-ui',
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'emoji',
  'math',
  'fangsong',
  '-apple-system',
  'blinkmacsystemfont',
]);

/**
 * The font families the design's text uses, tokens resolved: the first family of each stack, quotes stripped, generics
 * dropped, sorted and without duplicates.
 */
export function fontFamiliesOf(doc: Doc, tokens: TokenSet, mode: Mode): string[] {
  const found = new Set<string>();
  for (const node of Object.values(doc.nodes)) {
    const raw = node.type === 'text' ? node.font?.family.trim() : undefined;
    if (!raw) continue;
    const value = raw.includes('var(') ? resolveValue(raw, tokens, mode) : raw;
    const first =
      (value ?? '')
        .split(',')[0]
        ?.trim()
        .replace(/^['"]+|['"]+$/g, '') ?? '';
    if (first && !GENERIC.has(first.toLowerCase())) found.add(first);
  }
  return [...found].sort();
}
