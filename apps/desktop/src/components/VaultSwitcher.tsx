import { MagnifyingGlassIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { type VaultHit, type VaultNote, api } from '@/lib/api';

import { FileIcon } from './FileExplorer';

/** ⌘O: jumps to a note by its name, or by what it says (searched in the backend). The newest notes show first. */
export function VaultSwitcher({
  vault,
  recent,
  onOpen,
  onClose,
}: {
  vault: string;
  recent: VaultNote[];
  onOpen: (path: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<VaultHit[]>([]);
  const [at, setAt] = useState(0);
  const hits: VaultHit[] = query.trim()
    ? found
    : [...recent]
        .sort((a, b) => b.modified - a.modified)
        .slice(0, 8)
        .map((n) => ({ path: n.path, title: n.title, snippet: null }));

  useEffect(() => {
    if (!query.trim()) return;
    let current = true;
    const timer = setTimeout(() => {
      void api.vaultSearch(vault, query).then(
        (r) => {
          if (!current) return;
          setFound(r);
          setAt(0);
        },
        () => setFound([]),
      );
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [vault, query]);

  const choose = (path: string | undefined) => {
    if (!path) return;
    onOpen(path);
    onClose();
  };
  return (
    <div
      className="fixed inset-0 z-[60] grid animate-fade place-items-start justify-center bg-black/50 p-6 pt-[14vh]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Go to a note"
        className="flex max-h-[60vh] w-full max-w-lg animate-pop flex-col overflow-hidden rounded-xl border border-border-strong bg-panel shadow-[0_16px_48px_rgb(0_0_0/0.3)]"
      >
        <label className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <MagnifyingGlassIcon className="size-4 shrink-0 text-faint" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') setAt((i) => Math.min(i + 1, hits.length - 1));
              else if (e.key === 'ArrowUp') setAt((i) => Math.max(i - 1, 0));
              else if (e.key === 'Enter') choose(hits[at]?.path);
              else return;
              e.preventDefault();
            }}
            placeholder="Go to a note, by name or by what it says"
            aria-label="Go to a note"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-faint"
          />
        </label>
        <ul className="min-h-0 overflow-y-auto py-1">
          {hits.map((hit, i) => (
            <li key={hit.path}>
              <button
                type="button"
                onClick={() => choose(hit.path)}
                onMouseMove={() => setAt(i)}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${i === at ? 'bg-hover' : ''}`}
              >
                <FileIcon name={`${hit.title}.md`} className="size-4" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[13px]">{hit.title}</span>
                  <span className="truncate text-xs text-faint">{hit.snippet ?? hit.path}</span>
                </span>
              </button>
            </li>
          ))}
          {hits.length === 0 && <li className="px-3 py-3 text-xs text-faint">No note found.</li>}
        </ul>
      </div>
    </div>
  );
}
