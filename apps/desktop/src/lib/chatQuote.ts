import type { EditorView } from '@codemirror/view';
import { useSyncExternalStore } from 'react';

import { runCommand } from './commands';
import { focusedEditor } from './symbols';

/**
 * Lines of code sent to an agent from the Code tab ("Add to chat", as Cursor's ⌘L): a chip in a chat's composer, sent
 * as a fenced block with where it comes from; or an `@path#L12-30` mention for an agent in a terminal.
 */
export type Quote = {
  /** The file, from the project's folder (or absolute, outside it). */
  path: string;
  /** Lines, from 1, both included. */
  from: number;
  to: number;
  /** The fence's language: `ts`, `rust`… empty for none. */
  language: string;
  code: string;
};

/** `src/app.ts:L12-L30`, or `src/app.ts:L12` for one line. */
export function quoteLabel(quote: Quote): string {
  return quote.from === quote.to ? `${quote.path}:L${quote.from}` : `${quote.path}:L${quote.from}-L${quote.to}`;
}

/** As Claude Code's own mentions: `@src/app.ts#L12-30`, `@src/app.ts#L12`. */
export function quoteMention(quote: Pick<Quote, 'path' | 'from' | 'to'>): string {
  return quote.from === quote.to ? `@${quote.path}#L${quote.from}` : `@${quote.path}#L${quote.from}-${quote.to}`;
}

/** The quote as the agent reads it: where it is from, then the code fenced (longer than any fence inside it). */
export function quoteMarkdown(quote: Quote): string {
  const runs = quote.code.match(/`{3,}/g) ?? [];
  const fence = '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
  const code = quote.code.replace(/\n$/, '');
  return `${quoteLabel(quote)}\n${fence}${quote.language}\n${code}\n${fence}`;
}

/** The message sent: the quotes first, then what was typed. */
export function withQuotes(text: string, quotes: Quote[]): string {
  return [...quotes.map(quoteMarkdown), text].filter((part) => part.trim() !== '').join('\n\n');
}

const FENCES: Record<string, string> = {
  ts: 'ts',
  tsx: 'tsx',
  js: 'js',
  jsx: 'jsx',
  mjs: 'js',
  cjs: 'js',
  rs: 'rust',
  py: 'python',
  go: 'go',
  rb: 'ruby',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  sh: 'sh',
  zsh: 'sh',
  css: 'css',
  scss: 'scss',
  html: 'html',
  vue: 'vue',
  svelte: 'svelte',
  json: 'json',
  jsonc: 'jsonc',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  md: 'markdown',
  sql: 'sql',
  graphql: 'graphql',
};

/** The fence's language for a file: its extension's usual name, else none. */
export function fenceLanguage(path: string): string {
  const name = path.split('/').pop() ?? '';
  if (name === 'Dockerfile') return 'dockerfile';
  if (name === 'Makefile') return 'makefile';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? (FENCES[name.slice(dot + 1).toLowerCase()] ?? '') : '';
}

/**
 * The lines a selection covers, from 1: a selection ending at a line's start does not take that line, as in VS Code.
 * `lineAt` gives the line (from 1) and its start offset of a position.
 */
export function selectedLines(
  from: number,
  to: number,
  lineAt: (pos: number) => { number: number; from: number },
): [number, number] {
  const first = lineAt(from).number;
  const end = lineAt(to);
  const last = to > from && end.from === to && end.number > first ? end.number - 1 : end.number;
  return [first, last];
}

// The quotes waiting in each chat's composer, by chat id: they reach a chat before it mounts (a new one opened for
// them), and stay while its tab is elsewhere.
const pending = new Map<string, Quote[]>();
const listeners = new Set<() => void>();
const NONE: Quote[] = [];

function changed() {
  for (const listener of listeners) listener();
}

const sameQuote = (a: Quote, b: Quote) => a.path === b.path && a.from === b.from && a.to === b.to;

/** Adds a quote to a chat's composer; the same lines twice are one chip. */
export function addQuote(chatId: string, quote: Quote) {
  const list = pending.get(chatId) ?? [];
  if (list.some((q) => sameQuote(q, quote))) return;
  pending.set(chatId, [...list, quote]);
  changed();
}

export function removeQuote(chatId: string, quote: Quote) {
  const list = (pending.get(chatId) ?? []).filter((q) => !sameQuote(q, quote));
  if (list.length) pending.set(chatId, list);
  else pending.delete(chatId);
  changed();
}

/** Takes the chat's quotes, to send them. */
export function takeQuotes(chatId: string): Quote[] {
  const list = pending.get(chatId) ?? NONE;
  if (pending.delete(chatId)) changed();
  return list;
}

export function useQuotes(chatId: string): Quote[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pending.get(chatId) ?? NONE,
  );
}

// The editor a context menu's "Add to chat" was asked from: it may not have had the focus.
let asked: EditorView | null = null;

/** Adds the selection of `view` to the chat, as the shortcut does from the focused editor. */
export function addToChatFrom(view: EditorView) {
  asked = view;
  runCommand('addToChat');
}

/** The editor "Add to chat" reads: the one a menu named, else the one last focused. */
export function quotedEditor(): EditorView | null {
  const view = asked ?? focusedEditor();
  asked = null;
  return view?.dom.isConnected ? view : null;
}
