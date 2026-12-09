import { CaseSensitive, ChevronRight, Ellipsis, ListCollapse, Regex, WholeWord, X } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { type Project, type SearchHit, type SearchResult, api, errorMessage } from '@/lib/api';
import { baseName } from '@/lib/format';
import type { OpenOptions } from '@/lib/useEditor';

import { FileIcon } from './FileExplorer';
import { SkeletonList } from './Skeleton';

/**
 * Search across the folder's files, as VS Code's search view: match case (⌥⌘C), whole word (⌥⌘W) and regular
 * expression (⌥⌘R) toggles, files to include, results grouped by file. A click opens the file at the match.
 */
export function SearchPanel({
  project,
  focus,
  onOpenFile,
}: {
  project: Project;
  /** Changes when the field should take the focus (⇧⌘F). */
  focus: number;
  onOpenFile: (path: string, options?: OpenOptions) => void;
}) {
  const [query, setQuery] = useState(() => sessionStorage.getItem('ava.search.query') ?? '');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [showInclude, setShowInclude] = useState(false);
  const [include, setInclude] = useState('');
  const [result, setResult] = useState<SearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const field = input.current;
    if (!field) return;
    // What is selected in the page (the editor's selection) becomes the query, as VS Code does.
    const selection = window.getSelection()?.toString().trim();
    if (focus && selection && !selection.includes('\n')) setQuery(selection);
    field.focus();
    field.select();
  }, [focus]);

  useEffect(() => {
    sessionStorage.setItem('ava.search.query', query);
    if (!query) {
      setResult(null);
      setError(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setBusy(true);
      api
        .searchText(project.id, {
          query,
          caseSensitive,
          wholeWord,
          regex,
          include: include
            .split(',')
            .map((g) => g.trim())
            .filter(Boolean),
        })
        .then(
          (r) => {
            if (cancelled) return;
            setResult(r);
            setError(null);
          },
          (e: unknown) => !cancelled && setError(errorMessage(e)),
        )
        .finally(() => !cancelled && setBusy(false));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [project.id, query, caseSensitive, wholeWord, regex, include]);

  const groups = useMemo(() => {
    const map = new Map<string, SearchHit[]>();
    for (const hit of result?.hits ?? []) map.set(hit.path, [...(map.get(hit.path) ?? []), hit]);
    return [...map];
  }, [result]);

  const matcher = useMemo(() => {
    if (!query) return null;
    try {
      const source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(wholeWord ? `\\b(?:${source})\\b` : source, caseSensitive ? 'g' : 'gi');
    } catch {
      return null;
    }
  }, [query, regex, wholeWord, caseSensitive]);

  function onKey(event: React.KeyboardEvent) {
    if (!(event.altKey && (event.metaKey || event.ctrlKey))) return;
    const key = event.code;
    if (key === 'KeyC') setCaseSensitive((v) => !v);
    else if (key === 'KeyW') setWholeWord((v) => !v);
    else if (key === 'KeyR') setRegex((v) => !v);
    else return;
    event.preventDefault();
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onKey}>
      <div className="flex flex-col gap-1.5 px-2 pb-2">
        <div className="flex h-7 items-center rounded-md border border-border bg-window pr-0.5 focus-within:border-accent">
          <input
            ref={input}
            aria-label="Search in files"
            placeholder="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
            className="h-full min-w-0 flex-1 bg-transparent px-2 text-xs outline-none placeholder:text-faint"
          />
          <Toggle label="Match case (⌥⌘C)" on={caseSensitive} onClick={() => setCaseSensitive((v) => !v)}>
            <CaseSensitive />
          </Toggle>
          <Toggle label="Match whole word (⌥⌘W)" on={wholeWord} onClick={() => setWholeWord((v) => !v)}>
            <WholeWord />
          </Toggle>
          <Toggle label="Use regular expression (⌥⌘R)" on={regex} onClick={() => setRegex((v) => !v)}>
            <Regex />
          </Toggle>
        </div>
        <div className="flex items-center gap-1">
          <Toggle label="Files to include" on={showInclude} onClick={() => setShowInclude((v) => !v)}>
            <Ellipsis />
          </Toggle>
          <span className="flex-1 truncate text-[11px] text-muted" aria-live="polite">
            {summary(result, groups.length)}
          </span>
          {groups.length > 0 && (
            <Toggle label="Collapse all" on={false} onClick={() => setCollapsed(new Set(groups.map(([path]) => path)))}>
              <ListCollapse />
            </Toggle>
          )}
          {query && (
            <Toggle label="Clear" on={false} onClick={() => setQuery('')}>
              <X />
            </Toggle>
          )}
        </div>
        {showInclude && (
          <input
            aria-label="Files to include"
            placeholder="Files to include, e.g. src/, *.ts"
            value={include}
            onChange={(e) => setInclude(e.target.value)}
            className="h-7 rounded-md border border-border bg-window px-2 text-xs outline-none placeholder:text-faint focus:border-accent"
          />
        )}
        {error && <p className="text-xs text-danger">{error}</p>}
      </div>

      {busy && !result && <SkeletonList rows={6} dense label="Searching" />}
      <ul aria-label="Search results" className="min-h-0 flex-1 overflow-auto pb-2 text-[13px]">
        {groups.map(([path, hits]) => {
          const closed = collapsed.has(path);
          const dir = path.slice(0, path.length - baseName(path).length).replace(/\/$/, '');
          return (
            <li key={path}>
              <button
                type="button"
                title={path}
                onClick={() =>
                  setCollapsed((set) => {
                    const next = new Set(set);
                    if (next.has(path)) next.delete(path);
                    else next.add(path);
                    return next;
                  })
                }
                className="flex h-6 w-full cursor-pointer items-center gap-1.5 pr-2 pl-1.5 text-left hover:bg-hover/70"
              >
                <ChevronRight
                  className={`size-3.5 shrink-0 text-faint transition-transform duration-100 ${closed ? '' : 'rotate-90'}`}
                />
                <FileIcon name={baseName(path)} />
                <span className="shrink-0 truncate">{baseName(path)}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-faint">{dir}</span>
                <span className="shrink-0 rounded-full bg-active px-1.5 text-[10px] text-muted tabular-nums">
                  {hits.length}
                </span>
              </button>
              {!closed && (
                <ul>
                  {hits.map((hit) => (
                    <li key={`${hit.line}:${hit.column}`}>
                      <button
                        type="button"
                        title={`${path}:${hit.line}`}
                        onClick={() =>
                          onOpenFile(path, {
                            line: hit.line,
                            column: hit.column,
                            length: matchLength(hit, matcher),
                          })
                        }
                        onDoubleClick={() => onOpenFile(path, { pin: true, line: hit.line, column: hit.column })}
                        className="flex h-6 w-full cursor-pointer items-center pr-2 pl-9 text-left text-xs hover:bg-hover/70"
                      >
                        <span className="truncate text-muted">{highlight(hit, matcher)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Toggle({
  label,
  on,
  onClick,
  children,
}: {
  label: string;
  on: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      onClick={onClick}
      className={`grid size-6 shrink-0 place-items-center rounded [&_svg]:size-4 ${
        on
          ? 'bg-accent/20 text-foreground outline outline-1 outline-accent/60'
          : 'text-muted hover:bg-hover hover:text-foreground'
      }`}
    >
      {children}
    </button>
  );
}

function summary(result: SearchResult | null, files: number): string {
  if (!result) return '';
  if (result.hits.length === 0) return 'No results.';
  const more = result.truncated ? '+' : '';
  return `${result.hits.length}${more} result${result.hits.length === 1 ? '' : 's'} in ${files} file${files === 1 ? '' : 's'}`;
}

/** The line around the match, the match marked; long lines start a little before it. */
function highlight(hit: SearchHit, matcher: RegExp | null): ReactNode {
  const start = Math.max(0, hit.column - 1 - 24);
  const text = (start > 0 ? '…' : '') + hit.text.slice(start).trimEnd();
  const offset = start > 0 ? start - 1 : 0;
  const at = hit.column - 1 - offset;
  const length = matchLength(hit, matcher);
  if (length === 0) return text.trimStart();
  return (
    <>
      {text.slice(0, at).trimStart()}
      <mark className="rounded-sm bg-warning/30 text-foreground">{text.slice(at, at + length)}</mark>
      {text.slice(at + length)}
    </>
  );
}

function matchLength(hit: SearchHit, matcher: RegExp | null): number {
  if (!matcher) return 0;
  matcher.lastIndex = 0;
  const rest = hit.text.slice(hit.column - 1);
  const sticky = new RegExp(matcher.source, matcher.flags.replace('g', '') + 'y');
  return sticky.exec(rest)?.[0].length ?? 0;
}
