import { describe, expect, it } from 'vitest';

import {
  addQuote,
  fenceLanguage,
  type Quote,
  quoteLabel,
  quoteMarkdown,
  quoteMention,
  removeQuote,
  selectedLines,
  takeQuotes,
  withQuotes,
} from './chatQuote';

const quote: Quote = {
  path: 'src/lib/cart.ts',
  from: 12,
  to: 14,
  language: 'ts',
  code: 'export function total(cart: Cart) {\n  return cart.lines.reduce(sum, 0);\n}\n',
};

describe('quotes', () => {
  it('names the lines as `path:L12-L30`, one line as `path:L12`', () => {
    expect(quoteLabel(quote)).toBe('src/lib/cart.ts:L12-L14');
    expect(quoteLabel({ ...quote, to: 12 })).toBe('src/lib/cart.ts:L12');
  });

  it('mentions them as Claude Code does', () => {
    expect(quoteMention(quote)).toBe('@src/lib/cart.ts#L12-14');
    expect(quoteMention({ ...quote, to: 12 })).toBe('@src/lib/cart.ts#L12');
  });

  it('fences the code with its language, under where it is from', () => {
    expect(quoteMarkdown(quote)).toBe(
      'src/lib/cart.ts:L12-L14\n```ts\nexport function total(cart: Cart) {\n  return cart.lines.reduce(sum, 0);\n}\n```',
    );
  });

  it('fences longer than any fence in the code', () => {
    const markdown = quoteMarkdown({ ...quote, path: 'README.md', language: 'markdown', code: '```sh\npnpm i\n```' });
    expect(markdown.split('\n')[1]).toBe('````markdown');
    expect(markdown.endsWith('\n````')).toBe(true);
  });

  it('puts the quotes before the message', () => {
    expect(withQuotes('Why is this slow?', [quote])).toBe(`${quoteMarkdown(quote)}\n\nWhy is this slow?`);
    expect(withQuotes('  ', [quote])).toBe(quoteMarkdown(quote));
    expect(withQuotes('Hi', [])).toBe('Hi');
  });

  it('knows the usual fence names', () => {
    expect(fenceLanguage('apps/desktop/src-tauri/src/ide.rs')).toBe('rust');
    expect(fenceLanguage('web/App.tsx')).toBe('tsx');
    expect(fenceLanguage('Dockerfile')).toBe('dockerfile');
    expect(fenceLanguage('LICENSE')).toBe('');
    expect(fenceLanguage('.env')).toBe('');
  });

  it('counts the selected lines as VS Code does', () => {
    // Three lines of ten characters: line n starts at (n - 1) * 11.
    const lineAt = (pos: number) => {
      const number = Math.floor(pos / 11) + 1;
      return { number, from: (number - 1) * 11 };
    };
    expect(selectedLines(2, 30, lineAt)).toEqual([1, 3]);
    // Ending at the start of line 3 does not take line 3.
    expect(selectedLines(0, 22, lineAt)).toEqual([1, 2]);
    // A cursor is its line.
    expect(selectedLines(22, 22, lineAt)).toEqual([3, 3]);
  });

  it('keeps a chat’s quotes until sent, the same lines once', () => {
    addQuote('chat-1', quote);
    addQuote('chat-1', { ...quote });
    addQuote('chat-1', { ...quote, from: 40, to: 41 });
    removeQuote('chat-1', { ...quote, from: 40, to: 41 });
    expect(takeQuotes('chat-1')).toEqual([quote]);
    expect(takeQuotes('chat-1')).toEqual([]);
  });
});
