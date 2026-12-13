import { ArrowClockwiseIcon, MagnifyingGlassIcon, PlayIcon } from '@getnothing/icons';
import { useEffect, useMemo, useState } from 'react';

import { type Project, type Script, api, errorMessage } from '@/lib/api';

const LAST = 'ava.run.last.';

/**
 * Run: the project's scripts and tasks (package.json, Cargo, Makefile, justfile, Deno, .vscode/tasks.json). A click
 * runs one in a terminal tab, in its folder; the last one run stays on top.
 */
export function RunPanel({
  project,
  onRun,
}: {
  project: Project;
  onRun: (command: string[], title: string, dir: string) => void;
}) {
  const [scripts, setScripts] = useState<Script[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [read, setRead] = useState(0);
  const [last, setLast] = useState(() => localStorage.getItem(LAST + project.id));
  useEffect(() => {
    let live = true;
    void api.projectScripts(project.id).then(
      (found) => live && (setScripts(found), setError(null)),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [project.id, project.workspace, read]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, Script[]>();
    for (const s of scripts ?? []) {
      if (q && !`${s.name} ${s.detail}`.toLowerCase().includes(q)) continue;
      map.set(s.source, [...(map.get(s.source) ?? []), s]);
    }
    return [...map.entries()];
  }, [scripts, query]);

  const key = (s: Script) => `${s.source}\u0000${s.name}`;
  const lastScript = scripts?.find((s) => key(s) === last) ?? null;
  function run(script: Script) {
    localStorage.setItem(LAST + project.id, key(script));
    setLast(key(script));
    onRun(['/bin/zsh', '-ilc', script.command], script.name, script.dir);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 px-2 pb-1.5">
        <div className="relative flex-1">
          <MagnifyingGlassIcon className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-faint" />
          <input
            aria-label="Filter scripts"
            placeholder="Filter scripts"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-7 w-full rounded-control border border-border-strong bg-panel pr-2 pl-7 text-xs outline-none placeholder:text-faint focus:border-accent"
          />
        </div>
        <button
          type="button"
          aria-label="Read the scripts again"
          title="Read the scripts again"
          onClick={() => setRead((n) => n + 1)}
          className="grid size-7 place-items-center rounded-md text-muted hover:bg-hover hover:text-foreground"
        >
          <ArrowClockwiseIcon className="size-3.5" />
        </button>
      </div>
      {lastScript && !query && (
        <button
          type="button"
          onClick={() => run(lastScript)}
          className="mx-2 mb-2 flex items-center gap-2 rounded-md border border-border px-2 py-1.5 text-left text-xs hover:bg-hover"
          title={lastScript.command}
        >
          <PlayIcon className="size-3.5 shrink-0 text-success" />
          <span className="min-w-0 flex-1 truncate">
            Run again: <span className="font-medium">{lastScript.name}</span>
          </span>
          <span className="shrink-0 text-faint">{lastScript.source}</span>
        </button>
      )}
      {error && <p className="px-3 py-2 text-xs text-danger">{error}</p>}
      {scripts && scripts.length === 0 && (
        <p className="px-3 py-2 text-xs text-muted">
          No scripts found: package.json, Cargo.toml, Makefile, justfile, deno.json or .vscode/tasks.json.
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto pb-2">
        {groups.map(([source, list]) => (
          <section key={source} aria-label={source} className="mb-1">
            <h3 className="px-3 pt-2 pb-1 text-[11px] font-medium text-faint">{source}</h3>
            {list.map((s) => (
              <button
                key={s.name}
                type="button"
                onClick={() => run(s)}
                title={`${s.command}${s.dir ? ` (in ${s.dir})` : ''}`}
                className="group flex h-7 w-full items-center gap-2 px-3 text-left text-[13px] hover:bg-hover/70"
              >
                <PlayIcon className="size-3.5 shrink-0 text-faint group-hover:text-success" />
                <span className="shrink-0 font-medium">{s.name}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-faint">{s.detail}</span>
              </button>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
