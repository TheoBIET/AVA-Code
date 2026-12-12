import { describe, expect, it } from 'vitest';

import type { FileEntry } from './api';
import { excluder, globTest, outermost, sorted } from './fileTree';
import { timeAgo } from './time';
import { joinNote, newNotePath, projectSlug, resolveNote, splitNote, wikilinkAt } from './vaultLinks';

describe('globTest (files.exclude)', () => {
  it('matches `**`, `*`, `?` and `{a,b}` as VS Code does', () => {
    expect(globTest('**/node_modules')('node_modules')).toBe(true);
    expect(globTest('**/node_modules')('apps/web/node_modules')).toBe(true);
    expect(globTest('*.log')('debug.log')).toBe(true);
    expect(globTest('*.log')('logs/debug.log')).toBe(false);
    expect(globTest('file?.ts')('file1.ts')).toBe(true);
    expect(globTest('**/*.{js,map}')('dist/app.js.map')).toBe(true);
    expect(globTest('**/*.{js,map}')('dist/app.ts')).toBe(false);
  });

  it('takes regex characters literally', () => {
    expect(globTest('a+b.txt')('a+b.txt')).toBe(true);
    expect(globTest('a+b.txt')('aab.txt')).toBe(false);
  });

  it('turns on only the globs set to true', () => {
    const excluded = excluder({ '**/.git': true, '**/dist': false });
    expect(excluded('.git')).toBe(true);
    expect(excluded('dist')).toBe(false);
    expect(excluder(null)('.git')).toBe(false);
  });
});

describe('explorer order', () => {
  const entry = (name: string, dir = false): FileEntry => ({ name, path: name, dir, symlink: false });
  const names = (order: unknown) =>
    sorted([entry('b.ts'), entry('src', true), entry('a10.md'), entry('a2.md'), entry('docs', true)], order).map(
      (e) => e.name,
    );

  it('puts folders first by default, names compared with their numbers', () => {
    expect(names('default')).toEqual(['docs', 'src', 'a2.md', 'a10.md', 'b.ts']);
  });

  it('mixes, puts files first, or sorts by type when asked', () => {
    expect(names('mixed')).toEqual(['a2.md', 'a10.md', 'b.ts', 'docs', 'src']);
    expect(names('filesFirst')).toEqual(['a2.md', 'a10.md', 'b.ts', 'docs', 'src']);
    expect(names('type')).toEqual(['docs', 'src', 'a2.md', 'a10.md', 'b.ts']);
  });

  it('keeps only the outermost of nested paths', () => {
    expect(outermost(['src', 'src/lib/a.ts', 'srcs/b.ts', 'docs/x.md'])).toEqual(['src', 'srcs/b.ts', 'docs/x.md']);
  });
});

describe('vault links', () => {
  it('names a project’s folder as the backend does', () => {
    expect(projectSlug('Halden Store')).toBe('halden-store');
    expect(projectSlug('  Café & Co. ')).toBe('café-co');
    expect(projectSlug('!!!')).toBe('project');
  });

  it('finds the wikilink under the caret, alias and heading taken off', () => {
    const text = 'See [[Roadmap#Q1|the plan]] and [[Notes]].';
    expect(wikilinkAt(text, 8)).toEqual({ target: 'Roadmap', start: 4, end: 27 });
    expect(wikilinkAt(text, 2)).toBeNull();
    expect(wikilinkAt(text, 35)?.target).toBe('Notes');
  });

  it('resolves a link by path first, else by name anywhere, the shortest path winning', () => {
    const paths = ['projects/store/Roadmap.md', 'Roadmap.md', 'archive/old/roadmap.md'];
    expect(resolveNote('projects/store/Roadmap', paths)).toBe('projects/store/Roadmap.md');
    expect(resolveNote('roadmap', paths)).toBe('Roadmap.md');
    expect(resolveNote('old/roadmap', paths)).toBe('archive/old/roadmap.md');
    expect(resolveNote('Missing', paths)).toBeNull();
  });

  it('makes a new note next to the one it is linked from, unless the link is a path', () => {
    expect(newNotePath('Idea', 'projects/store/Roadmap.md')).toBe('projects/store/Idea.md');
    expect(newNotePath('inbox/Idea', 'projects/store/Roadmap.md')).toBe('inbox/Idea.md');
    expect(newNotePath('Idea', 'Home.md')).toBe('Idea.md');
  });

  it('keeps a note’s properties when its text changes', () => {
    const note = '---\ntags: [a]\n---\n\nOld text\n';
    expect(splitNote(note)).toEqual({ properties: '---\ntags: [a]\n---\n\n', body: 'Old text\n' });
    expect(joinNote(note, 'New text\n\n')).toBe('---\ntags: [a]\n---\n\nNew text\n');
    expect(splitNote('No properties')).toEqual({ properties: '', body: 'No properties' });
  });
});

describe('timeAgo', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  it('says how long ago in the largest unit', () => {
    expect(timeAgo('2026-12-12T11:59:30Z', now)).toBe('just now');
    expect(timeAgo('2026-12-12T09:00:00Z', now)).toBe('3 hr. ago');
    expect(timeAgo('2026-12-11T12:00:00Z', now)).toBe('yesterday');
    expect(timeAgo('2026-11-28T12:00:00Z', now)).toBe('2 wk. ago');
  });
});
