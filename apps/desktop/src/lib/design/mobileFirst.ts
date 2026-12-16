// Whether a page writes its classes mobile first. Kept apart from `styling.ts`: the frame agent reads it, without
// tailwind-merge.

const SIZES = new Set(['sm', 'md', 'lg', 'xl', '2xl']);

/** A class's first variant (`md` of `md:hover:p-4`), outside brackets; empty when it has none. */
function firstVariant(token: string): string {
  let depth = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (c === ':' && depth === 0) return token.slice(0, i);
  }
  return '';
}

/** Whether classes are written mobile first: sizes said apart from `sm` up (`md:p-8`) rather than below (`max-md:p-2`). */
export function writtenMobileFirst(classes: Iterable<string>): boolean {
  let up = 0;
  let down = 0;
  for (const token of classes) {
    const first = firstVariant(token);
    if (SIZES.has(first)) up++;
    else if (first.startsWith('max-') && SIZES.has(first.slice(4))) down++;
  }
  return up >= 5 && up > down * 3;
}
