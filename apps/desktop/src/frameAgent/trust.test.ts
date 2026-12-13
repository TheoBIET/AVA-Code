import { expect, it } from 'vitest';

import { candidates, isAllowed, parseParents, replyTarget } from './trust';

it('parseParents keeps origins and drops anything else', () => {
  expect(parseParents('tauri://localhost  http://tauri.localhost\nhttp://localhost:1430')).toEqual([
    'tauri://localhost',
    'http://tauri.localhost',
    'http://localhost:1430',
  ]);
  expect(parseParents(null)).toEqual([]);
  expect(parseParents('')).toEqual([]);
  expect(
    parseParents('* null https://evil.example/path http://a@b //x javascript:alert(1) HTTP://Tauri.Localhost'),
  ).toEqual(['http://tauri.localhost']);
  expect(parseParents('http://a.test http://a.test')).toEqual(['http://a.test']);
  expect(parseParents(Array.from({ length: 20 }, (_, i) => `http://h${i}.test`).join(' '))).toHaveLength(8);
});

it('isAllowed takes the listed origins and the page’s own, never null', () => {
  const parents = ['tauri://localhost', 'http://localhost:1430'];
  expect(isAllowed('tauri://localhost', parents, 'http://127.0.0.1:51000')).toBe(true);
  expect(isAllowed('http://127.0.0.1:51000', parents, 'http://127.0.0.1:51000')).toBe(true);
  expect(isAllowed('https://evil.example', parents, 'http://127.0.0.1:51000')).toBe(false);
  expect(isAllowed('null', parents, 'null')).toBe(false);
  expect(isAllowed('', [], '')).toBe(false);
});

it('ready goes only to origins a target origin can name', () => {
  expect(candidates(['tauri://localhost', 'http://tauri.localhost'], 'http://127.0.0.1:5')).toEqual([
    'http://tauri.localhost',
    'http://127.0.0.1:5',
  ]);
  expect(candidates([], 'null')).toEqual([]);
});

it('replies name a verified web origin, and fall back to * for a custom scheme', () => {
  expect(replyTarget('http://localhost:1430')).toBe('http://localhost:1430');
  expect(replyTarget('tauri://localhost')).toBe('*');
});
