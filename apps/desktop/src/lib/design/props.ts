/*
 * What the properties panel needs that is not drawing: the value several nodes share, numbers typed by hand, whole
 * attributes patched field by field (a `set` replaces the whole attribute), and the lists the pickers show. Pure.
 */
import { resolveValue, type TokenSet } from './tokens';
import type { Change, Doc, Mode, Node } from './types';

/** What a field shows for several nodes: their common value, or that they differ. */
export type Shared<T> = { mixed: false; value: T | undefined } | { mixed: true };

/** The value every node has for a field (none included), or that they are mixed. Compared by content. */
export function sharedValue<T>(nodes: Node[], get: (node: Node) => T | undefined): Shared<T> {
  const first = nodes[0] ? get(nodes[0]) : undefined;
  const key = JSON.stringify(first ?? null);
  for (const node of nodes) if (JSON.stringify(get(node) ?? null) !== key) return { mixed: true };
  return { mixed: false, value: first };
}

/** A number typed in a field: null when it is empty, not a number or outside the bounds' integer rule. */
export function parseNumber(text: string, opts: { min?: number; max?: number; integer?: boolean } = {}): number | null {
  const trimmed = text.trim().replace(',', '.');
  if (trimmed === '' || !/^[-+]?(\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
  let n = Number(trimmed);
  if (!Number.isFinite(n)) return null;
  if (opts.integer) n = Math.round(n);
  if (opts.min !== undefined) n = Math.max(opts.min, n);
  if (opts.max !== undefined) n = Math.min(opts.max, n);
  // Floating-point dust from dragging (0.1 + 0.2) never reaches the file.
  return Math.round(n * 1000) / 1000;
}

/** One `set` per node: the attribute becomes `value` (null clears it). */
export function setEach(ids: string[], attr: string, value: unknown): Change[] {
  return ids.map((id) => ({ op: 'set', id, attr, value }));
}

/**
 * One `set` per node of an object attribute (`layout`, `font`, `sizing`) with `patch` laid over what the node has,
 * `base` when it has none. A patched field set to undefined is left out.
 */
export function patchEach(
  doc: Doc,
  ids: string[],
  attr: string,
  patch: Record<string, unknown>,
  base: object = {},
): Change[] {
  return ids.flatMap((id): Change[] => {
    const node = doc.nodes[id] as Record<string, unknown> | undefined;
    if (!node) return [];
    const own = node[attr];
    const merged: Record<string, unknown> = { ...(typeof own === 'object' && own !== null ? own : base), ...patch };
    for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    return [{ op: 'set', id, attr, value: merged }];
  });
}

const COLOUR_FUNCTIONS = /^(#[0-9a-f]{3,8}$|(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix)\()/i;

/** Whether a literal looks like a colour: what the colour picker lists among the tokens. */
export function isColorValue(value: string): boolean {
  const v = value.trim();
  return COLOUR_FUNCTIONS.test(v) || v === 'transparent' || v === 'currentColor';
}

/** The tokens that are colours in `mode`, by name, with what they resolve to. */
export function colorTokens(tokens: TokenSet, mode: Mode): { name: string; value: string }[] {
  const names = new Set([...Object.keys(tokens.light), ...Object.keys(tokens.dark)]);
  const out: { name: string; value: string }[] = [];
  for (const name of [...names].sort()) {
    const value = resolveValue(`var(--${name})`, tokens, mode);
    if (value !== null && isColorValue(value)) out.push({ name, value });
  }
  return out;
}

/** The name inside a stored `var(--name)`, when the value is exactly one. */
export function tokenOf(value: string): string | null {
  return /^var\(\s*--([^,)\s]+)\s*\)$/.exec(value.trim())?.[1] ?? null;
}

/** The font choices: the tokens named `font-*` (stored as `var(--font-x)`), then the Mac's families by name. */
export function fontChoices(
  listed: string[],
  tokens: TokenSet,
  mode: Mode,
): { tokens: { name: string; value: string }[]; families: string[] } {
  const names = new Set([...Object.keys(tokens.light), ...Object.keys(tokens.dark)]);
  const fromTokens = [...names]
    .filter((n) => n.startsWith('font-'))
    .sort()
    .flatMap((name) => {
      const value = resolveValue(`var(--${name})`, tokens, mode);
      return value && /[a-z]/i.test(value) ? [{ name, value }] : [];
    });
  return { tokens: fromTokens, families: [...new Set(listed)].sort((a, b) => a.localeCompare(b)) };
}

/** A time in the past in the few words the history shows: "just now", "5 min ago", "3 h ago", "2 d ago". */
export function relativeTime(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

/** The `#rrggbb` the native colour picker shows for a resolved colour: hex of 3, 6 or 8 digits (alpha dropped), else black. */
export function pickerHex(value: string | null): string {
  const m = value ? /^#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})$/i.exec(value.trim()) : null;
  const hex = m?.[1];
  if (!hex) return '#000000';
  if (hex.length === 3) return `#${[...hex].map((c) => c + c).join('')}`.toLowerCase();
  return `#${hex.slice(0, 6)}`.toLowerCase();
}

/** What a colour field stores for typed text: a bare token name (or `--name`) becomes `var(--name)`, else as typed. */
export function colorFromInput(input: string, tokenNames: string[]): string {
  const typed = input.trim();
  const bare = typed.replace(/^--/, '');
  return tokenNames.includes(bare) ? `var(--${bare})` : typed;
}
