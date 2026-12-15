/** Emmet's own types are out of reach: its package.json exports only its code. What `lib/emmet.ts` uses of it. */
declare module 'emmet' {
  type Config = { type: 'markup' | 'stylesheet'; syntax: string; options?: Record<string, unknown> };
  export default function expandAbbreviation(abbreviation: string, config: Config): string;
  export function extract(
    line: string,
    pos: number,
    options: { type: 'markup' | 'stylesheet'; lookAhead: boolean },
  ): { abbreviation: string; location: number; start: number; end: number } | undefined;
  export function resolveConfig(config: Config): { snippets: Record<string, string> };
}
