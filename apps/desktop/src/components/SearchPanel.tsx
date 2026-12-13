import {
  ArrowsInLineVerticalIcon,
  BookOpenIcon,
  CaretRightIcon,
  DotsThreeIcon,
  TextAaIcon,
  XIcon,
} from '@getnothing/icons';
import { Regex, Replace, ReplaceAll, WholeWord } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { type Project, type SearchHit, type SearchResult, api, errorMessage } from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import { baseName } from '@/lib/format';
import { keyLabel } from '@/lib/platform';
import type { OpenOptions } from '@/lib/useEditor';

import { FileIcon } from './FileExplorer';
import { useOverlay } from './Overlay';
import { SkeletonList } from './Skeleton';

/**
 * Search across the folder's files, as VS Code's search view: match case (⌥⌘C), whole word (⌥⌘W) and regular
 * expression (⌥⌘R) toggles, files to include, results grouped by file. A click opens the file at the match.
 */
export function SearchPanel({
  project,
  focus,
  onOpenFile,
  openFiles = [],
}: {
  project: Project;
  /** The files open in the editor, and whether they have unsaved changes: "open editors only", and kept from replace. */
  openFiles?: { path: string; dirty: boolean }[];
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
  const [exclude, setExclude] = useState('');
  const [openOnly, setOpenOnly] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [replacement, setReplacement] = useState('');
  const [searched, setSearched] = useState(0);
  const { confirm } = useOverlay();
  // search.exclude and files.exclude: the globs set to true, left out as VS Code does.
  const searchExclude = useSettingValue('search.exclude');
  const filesExclude = useSettingValue('files.exclude');
  const settingsExclude = useMemo(
    () =>
      [searchExclude, filesExclude].flatMap((value) =>
        value && typeof value === 'object'
          ? Object.entries(value)
              .filter(([, on]) => on === true)
              .map(([glob]) => glob.replace(/^\*\*\//, ''))
          : [],
      ),
    [searchExclude, filesExclude],
  );
  const openPaths = openFiles.map((f) => f.path).join('\n');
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
          exclude: [
            ...exclude
              .split(',')
              .map((g) => g.trim())
              .filter(Boolean),
            ...settingsExclude,
          ],
          only: openOnly ? openPaths.split('\n').filter(Boolean) : null,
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
  }, [
    project.id,
    query,
    caseSensitive,
    wholeWord,
    regex,
    include,
    exclude,
    settingsExclude,
    openOnly,
    openPaths,
    searched,
  ]);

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

  /** Replaces the given matches of one file (all of them with `null`) on disk; files with unsaved changes are kept. */
  async function replaceIn(path: string, hits: SearchHit[] | null): Promise<boolean> {
    if (!matcher) return false;
    if (openFiles.some((f) => f.path === path && f.dirty)) {
      setError(`${baseName(path)} has unsaved changes: save it first.`);
      return false;
    }
    const file = await api.readFile(project.id, path);
    if (file.text === null) return false;
    const one = new RegExp(matcher.source, matcher.flags.replace('g', ''));
    let text: string;
    if (hits === null) text = file.text.replace(new RegExp(matcher.source, matcher.flags), replacement);
    else {
      const lines = file.text.split('\n');
      const sticky = new RegExp(matcher.source, `${matcher.flags.replace('g', '')}y`);
      // From the last match up, so earlier columns stay right.
      for (const hit of [...hits].sort((a, b) => b.line - a.line || b.column - a.column)) {
        const line = lines[hit.line - 1];
        if (line === undefined) continue;
        sticky.lastIndex = hit.column - 1;
        const found = sticky.exec(line);
        if (!found) continue;
        lines[hit.line - 1] =
          line.slice(0, hit.column - 1) +
          found[0].replace(one, replacement) +
          line.slice(hit.column - 1 + found[0].length);
      }
      text = lines.join('\n');
    }
    if (text === file.text) return false;
    await api.writeFile(project.id, path, text);
    return true;
  }

  async function replace(path: string | null, hits: SearchHit[] | null) {
    try {
      if (path === null) {
        const files = groups.length;
        const count = result?.hits.length ?? 0;
        const ok = await confirm({
          title: `Replace ${count}${result?.truncated ? '+' : ''} matches in ${files} file${files === 1 ? '' : 's'}?`,
          body: replacement ? `With “${replacement}”.` : 'The matches are deleted.',
          confirmLabel: 'Replace all',
        });
        if (!ok) return;
        for (const [file] of groups) await replaceIn(file, null);
      } else await replaceIn(path, hits);
    } catch (e) {
      setError(errorMessage(e));
    }
    setSearched((n) => n + 1);
  }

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
        <div className="flex items-start gap-1">
          <button
            type="button"
            aria-label={replacing ? 'Hide replace' : 'Replace'}
            title={replacing ? 'Hide replace' : 'Replace'}
            aria-expanded={replacing}
            onClick={() => setReplacing((v) => !v)}
            className="grid h-7 w-4 shrink-0 place-items-center rounded text-faint hover:bg-hover hover:text-foreground"
          >
            <CaretRightIcon className={`size-3.5 transition-transform duration-100 ${replacing ? 'rotate-90' : ''}`} />
          </button>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex h-7 items-center rounded-control border border-border-strong bg-panel pr-0.5 focus-within:border-accent">
              <input
                ref={input}
                aria-label="Search in files"
                placeholder="Search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
                className="h-full min-w-0 flex-1 bg-transparent px-2 text-xs outline-none placeholder:text-faint"
              />
              <Toggle
                label={keyLabel('Match case (⌥⌘C)')}
                on={caseSensitive}
                onClick={() => setCaseSensitive((v) => !v)}
              >
                <TextAaIcon />
              </Toggle>
              <Toggle label={keyLabel('Match whole word (⌥⌘W)')} on={wholeWord} onClick={() => setWholeWord((v) => !v)}>
                <WholeWord />
              </Toggle>
              <Toggle label={keyLabel('Use regular expression (⌥⌘R)')} on={regex} onClick={() => setRegex((v) => !v)}>
                <Regex />
              </Toggle>
            </div>
            {replacing && (
              <div className="flex h-7 items-center gap-0.5">
                <input
                  aria-label="Replace with"
                  placeholder="Replace"
                  value={replacement}
                  onChange={(e) => setReplacement(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.altKey) void replace(null, null);
                  }}
                  className="h-full min-w-0 flex-1 rounded-control border border-border-strong bg-panel px-2 text-xs outline-none placeholder:text-faint focus:border-accent"
                />
                <Toggle
                  label={keyLabel('Replace all (⌥⌘↩)')}
                  on={false}
                  disabled={!matcher || groups.length === 0}
                  onClick={() => void replace(null, null)}
                >
                  <ReplaceAll />
                </Toggle>
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Toggle label="Files to include" on={showInclude} onClick={() => setShowInclude((v) => !v)}>
            <DotsThreeIcon />
          </Toggle>
          <span className="flex-1 truncate text-[11px] text-muted" aria-live="polite">
            {summary(result, groups.length)}
          </span>
          {groups.length > 0 && (
            <Toggle label="Collapse all" on={false} onClick={() => setCollapsed(new Set(groups.map(([path]) => path)))}>
              <ArrowsInLineVerticalIcon />
            </Toggle>
          )}
          {query && (
            <Toggle label="Clear" on={false} onClick={() => setQuery('')}>
              <XIcon />
            </Toggle>
          )}
        </div>
        {showInclude && (
          <>
            <div className="flex h-7 items-center rounded-control border border-border-strong bg-panel pr-0.5 focus-within:border-accent">
              <input
                aria-label="Files to include"
                placeholder="Files to include, e.g. src/, *.ts"
                value={include}
                onChange={(e) => setInclude(e.target.value)}
                className="h-full min-w-0 flex-1 bg-transparent px-2 text-xs outline-none placeholder:text-faint"
              />
              <Toggle label="Search only in open editors" on={openOnly} onClick={() => setOpenOnly((v) => !v)}>
                <BookOpenIcon />
              </Toggle>
            </div>
            <input
              aria-label="Files to exclude"
              placeholder="Files to exclude, e.g. dist/, *.min.js"
              value={exclude}
              onChange={(e) => setExclude(e.target.value)}
              title={settingsExclude.length ? `Also left out (settings): ${settingsExclude.join(', ')}` : undefined}
              className="h-7 rounded-control border border-border-strong bg-panel px-2 text-xs outline-none placeholder:text-faint focus:border-accent"
            />
          </>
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
                <CaretRightIcon
                  className={`size-3.5 shrink-0 text-faint transition-transform duration-100 ${closed ? '' : 'rotate-90'}`}
                />
                <FileIcon name={baseName(path)} />
                <span className="shrink-0 truncate">{baseName(path)}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-faint">{dir}</span>
                <span className="shrink-0 rounded-full bg-active px-1.5 text-[10px] text-muted tabular-nums">
                  {hits.length}
                </span>
                {replacing && (
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label={`Replace in ${baseName(path)}`}
                    title="Replace in this file"
                    onClick={(e) => {
                      e.stopPropagation();
                      void replace(path, null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.stopPropagation();
                        void replace(path, null);
                      }
                    }}
                    className="grid size-5 shrink-0 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
                  >
                    <ReplaceAll className="size-3.5" />
                  </span>
                )}
              </button>
              {!closed && (
                <ul>
                  {hits.map((hit) => (
                    <li key={`${hit.line}:${hit.column}`} className="group/hit relative">
                      {replacing && (
                        <button
                          type="button"
                          aria-label={`Replace at line ${hit.line}`}
                          title="Replace"
                          onClick={() => void replace(path, [hit])}
                          className="absolute top-0.5 right-1 z-10 hidden size-5 place-items-center rounded bg-panel text-muted group-hover/hit:grid hover:text-foreground"
                        >
                          <Replace className="size-3.5" />
                        </button>
                      )}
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
                        <span className="truncate text-muted">
                          {highlight(hit, matcher, replacing ? replacement : null)}
                        </span>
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
  disabled = false,
  children,
}: {
  label: string;
  on: boolean;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`grid size-6 shrink-0 place-items-center rounded disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 ${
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

/** The line around the match, the match marked; long lines start a little before it. With a replacement, the match
 * struck through and what replaces it after. */
function highlight(hit: SearchHit, matcher: RegExp | null, replacement: string | null = null): ReactNode {
  const start = Math.max(0, hit.column - 1 - 24);
  const text = (start > 0 ? '…' : '') + hit.text.slice(start).trimEnd();
  const offset = start > 0 ? start - 1 : 0;
  const at = hit.column - 1 - offset;
  const length = matchLength(hit, matcher);
  if (length === 0) return text.trimStart();
  return (
    <>
      {text.slice(0, at).trimStart()}
      {replacement === null ? (
        <mark className="rounded-sm bg-warning/30 text-foreground">{text.slice(at, at + length)}</mark>
      ) : (
        <>
          <del className="rounded-sm bg-danger/20 text-foreground">{text.slice(at, at + length)}</del>
          <ins className="rounded-sm bg-success/20 text-foreground no-underline">
            {matcher
              ? text
                  .slice(at, at + length)
                  .replace(new RegExp(matcher.source, matcher.flags.replace('g', '')), replacement)
              : replacement}
          </ins>
        </>
      )}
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
