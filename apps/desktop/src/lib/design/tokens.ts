/*
 * Design tokens for the canvas: the file's own tokens merged with the repository's, and `var(--x)` resolved to a
 * literal, the way `src-tauri/src/design/tokens.rs` does. The canvas never relies on CSS variables, so AVA's own
 * `--primary` and friends cannot leak into a design.
 */
import { own } from './own';
import type { Mode, RepoTokens, TokenMap, Tokens } from './types';

export type TokenSet = { light: TokenMap; dark: TokenMap };

/** The most `var()` hops a value may take before it counts as a loop. */
const MAX_HOPS = 16;

/** The file's tokens with the repository's laid over them: the repository wins. */
export function mergeTokens(file: Tokens, repo: RepoTokens | null): TokenSet {
  return {
    light: { ...file.light, ...repo?.light },
    dark: { ...file.dark, ...repo?.dark },
  };
}

/** The variable `name` in `mode`; the dark theme falls back to the light one, as the cascade does. */
function lookup(name: string, tokens: TokenSet, mode: Mode): string | undefined {
  const bare = name.trim().replace(/^--/, '');
  return (mode === 'dark' ? own(tokens.dark, bare) : undefined) ?? own(tokens.light, bare);
}

/** Splits `a, b, c` at its first comma outside parentheses. */
function splitTopLevelComma(args: string): [string, string | null] {
  let depth = 0;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) return [args.slice(0, i), args.slice(i + 1)];
  }
  return [args, null];
}

function expand(value: string, tokens: TokenSet, mode: Mode, hops: number): string | null {
  if (hops > MAX_HOPS) return null;
  let out = '';
  let rest = value;
  for (;;) {
    const start = rest.indexOf('var(');
    if (start < 0) break;
    out += rest.slice(0, start);
    const argsStart = start + 4;
    let depth = 1;
    let end = -1;
    for (let i = argsStart; i < rest.length; i++) {
      if (rest[i] === '(') depth++;
      else if (rest[i] === ')' && --depth === 0) {
        end = i;
        break;
      }
    }
    if (end < 0) return null;
    const [name, fallback] = splitTopLevelComma(rest.slice(argsStart, end));
    const found = lookup(name, tokens, mode);
    let resolved: string | null;
    if (found !== undefined) resolved = expand(found, tokens, mode, hops + 1);
    else if (fallback !== null) resolved = expand(fallback.trim(), tokens, mode, hops + 1);
    else return null;
    if (resolved === null) return null;
    out += resolved;
    rest = rest.slice(end + 1);
  }
  return (out + rest).trim();
}

/**
 * The literal a colour, font family or other value comes to: every `var(--x)` or `var(--x, fallback)` in it replaced
 * by what it resolves to. `null` on a loop, a miss without a fallback, or more than 16 hops.
 */
export function resolveValue(value: string, tokens: TokenSet, mode: Mode): string | null {
  return expand(value, tokens, mode, 1);
}
