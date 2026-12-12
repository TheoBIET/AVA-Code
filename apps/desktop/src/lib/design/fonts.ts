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

/** The weights asked of Google Fonts: what a design's text uses, from body to bold. */
const WEIGHTS = '400;500;600;700';

/** A Google Fonts `css2` stylesheet for `family`, with the usual weights or plain (the family's default weight). */
export function googleFontsUrl(family: string, weights: boolean): string {
  const name = encodeURIComponent(family).replace(/%20/g, '+');
  return `https://fonts.googleapis.com/css2?family=${name}${weights ? `:wght@${WEIGHTS}` : ''}&display=swap`;
}
