import type { FileEntry } from '@/lib/api';

/** A `files.exclude` glob as a test on a path from the project's folder: `**`, `*`, `?`, `{a,b}`. */
export function globTest(glob: string): (path: string) => boolean {
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] ?? '';
    if (glob.startsWith('**/', i)) {
      source += '(?:.*/)?';
      i += 2;
    } else if (glob.startsWith('**', i)) {
      source += '.*';
      i += 1;
    } else if (c === '*') source += '[^/]*';
    else if (c === '?') source += '[^/]';
    else if (c === '{') source += '(?:';
    else if (c === '}') source += ')';
    else if (c === ',') source += '|';
    else source += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  const re = new RegExp(`^${source}$`);
  return (path) => re.test(path);
}

/** The globs `files.exclude` turns on (`{ "node_modules": true }`), as one test. */
export function excluder(setting: unknown): (path: string) => boolean {
  if (!setting || typeof setting !== 'object') return () => false;
  const tests = Object.entries(setting)
    .filter(([, on]) => on === true)
    .map(([glob]) => globTest(glob));
  return (path) => tests.some((test) => test(path));
}

export type SortOrder = 'default' | 'mixed' | 'filesFirst' | 'type';

const byName = (a: FileEntry, b: FileEntry) => a.name.localeCompare(b.name, undefined, { numeric: true });
const extension = (name: string) => (name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.') + 1) : '');

/** A folder's entries in `explorer.sortOrder`: folders first (default), mixed, files first, or by type. */
export function sorted(entries: FileEntry[], order: unknown): FileEntry[] {
  const list = [...entries];
  if (order === 'mixed') return list.sort(byName);
  if (order === 'filesFirst') return list.sort((a, b) => Number(a.dir) - Number(b.dir) || byName(a, b));
  if (order === 'type')
    return list.sort(
      (a, b) => Number(b.dir) - Number(a.dir) || extension(a.name).localeCompare(extension(b.name)) || byName(a, b),
    );
  return list.sort((a, b) => Number(b.dir) - Number(a.dir) || byName(a, b));
}

/** The paths, without those inside another one of them: moving a folder moves what it holds. */
export function outermost(paths: string[]): string[] {
  return paths.filter((p) => !paths.some((q) => q !== p && p.startsWith(`${q}/`)));
}
