/** A project's folder name in the vault, as the backend names it: lowercase words joined by hyphens. */
export function projectSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}._@]+/gu, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return slug || 'project';
}

/** The `[[wikilink]]` under an offset of a text: its target (alias and heading taken off) and where it spans. */
export function wikilinkAt(text: string, offset: number): { target: string; start: number; end: number } | null {
  for (const m of text.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
    const start = m.index;
    const end = start + m[0].length;
    if (offset < start || offset > end) continue;
    const target = (m[1] ?? '').split(/[|#]/)[0]?.trim() ?? '';
    return target ? { target, start, end } : null;
  }
  return null;
}

const stem = (path: string) => (path.split('/').pop() ?? path).replace(/\.md$/, '').toLowerCase();

/** The note a link names: a path from the vault's root (with or without `.md`), else a name anywhere, as Obsidian does. */
export function resolveNote(target: string, paths: readonly string[]): string | null {
  const wanted = target.endsWith('.md') ? target : `${target}.md`;
  const exact = paths.find((p) => p.toLowerCase() === wanted.toLowerCase());
  if (exact) return exact;
  const suffix = `/${wanted.toLowerCase()}`;
  const found = paths
    .filter((p) => stem(p) === stem(wanted) && (!target.includes('/') || p.toLowerCase().endsWith(suffix)))
    .sort((a, b) => a.length - b.length);
  return found[0] ?? null;
}

/** Where a note named by a link that does not exist yet is made: a path as typed, else next to the note it is in. */
export function newNotePath(target: string, from: string): string {
  const name = target.endsWith('.md') ? target : `${target}.md`;
  if (target.includes('/')) return name;
  const folder = from.includes('/') ? from.slice(0, from.lastIndexOf('/') + 1) : '';
  return `${folder}${name}`;
}

/** Hermes's core memory: only its memory tool writes it (`§`-separated entries). */
export const ownedByHermes = (path: string) => /^agents\/[^/]+\/(MEMORY|USER)\.md$/.test(path);

/** A note's YAML properties (the `---` block at its top, with the blank lines after it) and its text. */
export function splitNote(text: string): { properties: string; body: string } {
  const properties = /^---[ \t]*\r?\n(?:.*\r?\n)*?---[ \t]*(?:(?:\r?\n)+|$)/.exec(text)?.[0] ?? '';
  return { properties, body: text.slice(properties.length) };
}

/** A note with a new text: its properties as they were, and the line end files finish with. */
export const joinNote = (text: string, body: string) => `${splitNote(text).properties}${body.trimEnd()}\n`;
