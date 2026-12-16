import { LSPPlugin } from '@codemirror/lsp-client';
import type { EditorView } from '@codemirror/view';
import { type ReactNode, useCallback, useEffect, useState } from 'react';

import { api, type FileEntry } from '@/lib/api';
import { notify } from '@/lib/notify';
import type { Rect } from '@/lib/placement';
import { documentSymbols, type FileSymbol, onActivity, revealSymbol, siblingsOf, symbolsAround } from '@/lib/symbols';

import { MenuRow, Popover } from './design/Popover';
import { FileIcon, FolderIcon } from './FileExplorer';
import { markOf } from './Outline';

/** How long the typing and the cursor rest before the crumbs follow. */
const TYPING_MS = 500;
const CURSOR_MS = 80;
/** A menu's width, its left edge on the crumb's. */
const MENU_WIDTH = 272;
const MAX_ROWS = 300;

type Menu = { button: HTMLElement; anchor: Rect } & (
  | { kind: 'folder'; path: string; current: string; entries: FileEntry[] }
  | { kind: 'symbols'; current: FileSymbol; symbols: FileSymbol[] }
);

/** The file's symbols, read again once the typing rests, and the chain of them the cursor is in. */
function useSymbolPath(view: EditorView | null) {
  const [found, setFound] = useState<{ view: EditorView; symbols: FileSymbol[]; path: FileSymbol[] } | null>(null);
  useEffect(() => {
    if (!view) return undefined;
    let live = true;
    let symbols: FileSymbol[] = [];
    let reading = -1;
    let moving = -1;
    let waiting: unknown = null;
    const follow = () => {
      const path = symbolsAround(symbols, view.state.selection.main.head);
      setFound((was) =>
        was?.view === view &&
        was.symbols === symbols &&
        was.path.length === path.length &&
        was.path.every((s, i) => s === path[i])
          ? was
          : { view, symbols, path },
      );
    };
    const read = () => {
      // A server still starting has no symbols yet: guessed ones until it is up.
      const client = LSPPlugin.get(view)?.client;
      if (client && client !== waiting && !client.serverCapabilities) {
        waiting = client;
        void client.initializing.then(
          () => live && read(),
          () => {},
        );
      }
      const { doc } = view.state;
      void documentSymbols(view).then((list) => {
        // Typed meanwhile: the read that follows the typing has the right places.
        if (!live || view.state.doc !== doc) return;
        symbols = list;
        follow();
      });
    };
    read();
    const stop = onActivity(view, (changed) => {
      if (changed) {
        clearTimeout(reading);
        reading = window.setTimeout(read, TYPING_MS);
      } else {
        clearTimeout(moving);
        moving = window.setTimeout(follow, CURSOR_MS);
      }
    });
    return () => {
      live = false;
      stop();
      clearTimeout(reading);
      clearTimeout(moving);
    };
  }, [view]);
  return found?.view === view ? found : null;
}

/**
 * Where the cursor is, above the file, as VS Code's breadcrumbs: the folders, the file, then the symbols around the
 * cursor. Each opens a menu of what stands beside it: the folder's files to open, the sibling symbols to jump to.
 */
export function Breadcrumbs({
  projectId,
  path,
  view,
  onOpenFile,
}: {
  projectId: string;
  path: string;
  /** The file's editor; null for no symbols. */
  view: EditorView | null;
  onOpenFile: (path: string) => void;
}) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const close = useCallback(() => setMenu(null), []);
  const found = useSymbolPath(view);
  const parts = path.split('/');

  const anchorOf = (button: HTMLElement): Rect => {
    const box = button.getBoundingClientRect();
    return { left: box.left - 6, top: box.top, width: MENU_WIDTH, height: box.height };
  };
  const openFolder = (button: HTMLElement, folder: string, current: string) => {
    void api.listDir(projectId, folder).then(
      (entries) => setMenu({ kind: 'folder', path: folder, current, entries, button, anchor: anchorOf(button) }),
      (error: unknown) => {
        notify.error('Couldn’t list the folder', error);
      },
    );
  };

  return (
    <>
      <ol className="flex min-w-0 items-center">
        {parts.map((part, i) => {
          const here = parts.slice(0, i + 1).join('/');
          return (
            <Crumb
              key={here}
              first={i === 0}
              strong={i === parts.length - 1}
              open={menu?.kind === 'folder' && menu.current === here}
              label={`${part}: the files beside it`}
              onOpen={(button) => (menu ? close() : openFolder(button, parts.slice(0, i).join('/'), here))}
            >
              {part}
            </Crumb>
          );
        })}
        {found?.path.map((symbol) => (
          <Crumb
            key={`${symbol.depth}:${symbol.name}`}
            open={menu?.kind === 'symbols' && menu.current === symbol}
            label={`${symbol.kind} ${symbol.name}: the symbols beside it`}
            onOpen={(button) =>
              menu
                ? close()
                : setMenu({
                    kind: 'symbols',
                    current: symbol,
                    symbols: siblingsOf(found.symbols, symbol),
                    button,
                    anchor: anchorOf(button),
                  })
            }
          >
            <span aria-hidden className="mr-1 text-[10.5px] opacity-70">
              {markOf(symbol.kind)}
            </span>
            {symbol.name}
          </Crumb>
        ))}
      </ol>
      {menu && (
        <Popover
          // A folder picked in the menu opens in its place.
          key={menu.kind === 'folder' ? menu.path : menu.current.from}
          anchor={menu.anchor}
          button={menu.button}
          label={menu.kind === 'folder' ? `Files of ${menu.path || 'the project'}` : 'Symbols'}
          side="bottom"
          onClose={close}
          className="w-[272px] font-sans"
        >
          <div
            role="none"
            className="max-h-80 overflow-y-auto"
            // The menu focuses its rows without scrolling to them.
            onFocus={(event) => event.target.scrollIntoView({ block: 'nearest' })}
          >
            {menu.kind === 'folder' &&
              menu.entries.slice(0, MAX_ROWS).map((entry) => (
                <MenuRow
                  key={entry.path}
                  label={entry.name}
                  mark={
                    entry.dir ? (
                      <FolderIcon name={entry.name} open={false} className="size-4" />
                    ) : (
                      <FileIcon name={entry.name} className="size-4" />
                    )
                  }
                  checked={entry.path === menu.current}
                  onSelect={() => {
                    if (entry.dir) {
                      openFolder(menu.button, entry.path, menu.current);
                      return;
                    }
                    close();
                    onOpenFile(entry.path);
                  }}
                />
              ))}
            {menu.kind === 'symbols' &&
              menu.symbols.slice(0, MAX_ROWS).map((symbol) => (
                <MenuRow
                  key={`${symbol.from}:${symbol.name}`}
                  label={symbol.name}
                  mark={
                    <span aria-hidden className="w-4 shrink-0 text-center font-mono text-[11px] text-faint">
                      {markOf(symbol.kind)}
                    </span>
                  }
                  checked={symbol === menu.current}
                  onSelect={() => {
                    close();
                    if (view) revealSymbol(view, symbol);
                  }}
                />
              ))}
          </div>
        </Popover>
      )}
    </>
  );
}

function Crumb({
  first = false,
  strong = false,
  open,
  label,
  onOpen,
  children,
}: {
  first?: boolean;
  /** The file itself. */
  strong?: boolean;
  open: boolean;
  label: string;
  onOpen: (button: HTMLElement) => void;
  children: ReactNode;
}) {
  return (
    <li className="flex min-w-0 items-center">
      {!first && (
        <span aria-hidden className="px-0.5">
          ›
        </span>
      )}
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={(event) => onOpen(event.currentTarget)}
        className={`max-w-56 min-w-0 truncate rounded-chip px-1 py-0.5 transition-colors duration-[120ms] hover:bg-hover hover:text-foreground ${
          open ? 'bg-hover text-foreground' : ''
        } ${strong ? 'shrink-0 font-medium text-muted' : ''}`}
      >
        {children}
      </button>
    </li>
  );
}
