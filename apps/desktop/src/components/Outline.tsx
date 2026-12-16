import type { EditorView } from '@codemirror/view';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { documentSymbols, type FileSymbol, fileView, onFileViews, revealSymbol } from '@/lib/symbols';

import { Skeleton } from './Skeleton';

/** A symbol kind's mark, short and quiet: the Outline is read at a glance. */
const MARKS: Record<string, string> = {
  function: 'ƒ',
  method: 'ƒ',
  fn: 'ƒ',
  def: 'ƒ',
  func: 'ƒ',
  class: 'C',
  struct: 'S',
  interface: 'I',
  trait: 'T',
  type: 'T',
  enum: 'E',
  impl: 'i',
  mod: 'M',
  module: 'M',
  namespace: 'N',
  property: 'p',
  field: 'p',
  constant: 'c',
  const: 'c',
  let: 'v',
  variable: 'v',
};

/** A kind's mark; own keys only, so a `constructor` is not Object's. */
export const markOf = (kind: string) => (Object.hasOwn(MARKS, kind) ? MARKS[kind] : undefined) ?? '·';

/** How often the symbols are read again while the file changes. */
const REFRESH_MS = 1500;

/**
 * The open file's Outline, as VS Code's: its symbols (from the language server, or guessed from declarations) nested
 * as the file nests them. A click puts the cursor on one.
 */
export function Outline({ file }: { file: string | null }) {
  const view = useSyncExternalStore(onFileViews, () => (file ? fileView(file) : null));
  const [symbols, setSymbols] = useState<{ view: EditorView; list: FileSymbol[] } | null>(null);
  useEffect(() => {
    if (!view) return undefined;
    let live = true;
    let doc: unknown = null;
    const read = () => {
      if (doc === view.state.doc) return;
      doc = view.state.doc;
      void documentSymbols(view).then((list) => live && setSymbols({ view, list }));
    };
    read();
    const timer = window.setInterval(read, REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [view]);

  if (!file || !view) return <p className="px-3 py-1.5 text-xs text-muted">Open a file to see its outline.</p>;
  if (!symbols || symbols.view !== view) {
    return (
      <div aria-busy="true" aria-label="Reading the symbols" className="flex flex-col gap-2 px-3 py-1.5">
        <Skeleton className="h-3 w-2/5" />
        <Skeleton className="h-3 w-1/2" />
      </div>
    );
  }
  if (symbols.list.length === 0) return <p className="px-3 py-1.5 text-xs text-muted">No symbols in this file.</p>;
  return (
    <ul aria-label="Symbols">
      {symbols.list.map((symbol) => (
        <li key={`${symbol.from}:${symbol.name}`}>
          <button
            type="button"
            title={`${symbol.kind} ${symbol.name}${symbol.detail ? ` · ${symbol.detail}` : ''} · line ${symbol.line}`}
            onClick={() => revealSymbol(view, symbol)}
            style={{ paddingLeft: 12 + Math.min(symbol.depth, 6) * 12 }}
            className="flex h-row-tree w-full items-center gap-2 pr-2 text-left text-[13px] hover:bg-hover/70"
          >
            <span aria-hidden className="w-3 shrink-0 text-center font-mono text-[11px] text-faint">
              {markOf(symbol.kind)}
            </span>
            <span className="min-w-0 truncate">{symbol.name}</span>
            {symbol.detail && <span className="min-w-0 flex-1 truncate text-xs text-faint">{symbol.detail}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}
