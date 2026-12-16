import { ArrowClockwiseIcon, CaretDownIcon, CheckIcon, DatabaseIcon, WarningIcon } from '@getnothing/icons';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';

import {
  type DataSourceKind,
  type GrafanaDatasource,
  type PageDoc,
  type PageSource,
  type PageVariable,
  type ProfileBlock,
  type Project,
  type VarOption,
  api,
  errorMessage,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { type Resolution, canRun, directKind, isRealUid, kindLabel, resolveSource, typeLabel } from '@/lib/dataSources';
import { DEFAULT_RANGE, RANGES, REFRESHES, parseDuration, rangeLabel } from '@/lib/metrics';
import { ALL, displayValue, effectiveVariables, toggleValue } from '@/lib/pageVariables';

import { Button, IconButton, Input, Select } from '../ui';
import { AddSourceDialog } from './DataSources';
import { Dialog } from './PageDialog';

/**
 * A page's monitoring: its time range, how often it reads again, its variables' pickers and its map of data sources,
 * at the top of the page; the blocks read them from `MonitoringContext`.
 */

export type Monitoring = {
  /** The page's map of data sources, and its grid's columns (a block's points follow its share of the width). */
  doc: Pick<PageDoc, 'datasources'> & { columns?: number };
  /** Its variables with their choices and the values picked. */
  variables: PageVariable[];
  /** The window picked at the top, or the page's own. */
  range: string;
  /** How often its blocks read again, in seconds; never when null. */
  refresh: number | null;
  /** Grows when Refresh is pressed: every block reads again. */
  tick: number;
  /** Opens the map of data sources (at an entry), or the dialog to add a source of a kind. */
  onFix: (resolution: Resolution & { ok: false }) => void;
};

export const MonitoringContext = createContext<Monitoring | null>(null);
export const useMonitoring = () => useContext(MonitoringContext);

const isMetric = (kind: string) => kind.startsWith('metric');
export const hasMonitoring = (blocks: ProfileBlock[]) =>
  blocks.some((b) => isMetric(b.kind) || b.items.some((i) => isMetric(i.kind)));

type Picks = { range?: string; refresh?: string; values: Record<string, string[]> };
const picksKey = (projectId: string, slug: string) => `pages.picks.${projectId}.${slug}`;

/** A page's monitoring state: what is picked at its top (kept as view state), and its variables' loaded choices. */
export function useMonitoringState(project: Project, slug: string, doc: PageDoc) {
  const [picks, setPicksState] = useState<Picks>(() => peek<Picks>(picksKey(project.id, slug)) ?? { values: {} });
  const setPicks = (update: (p: Picks) => Picks) => setPicksState((p) => keep(picksKey(project.id, slug), update(p)));
  const [loaded, setLoaded] = useState<Record<string, VarOption[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [tick, setTick] = useState(0);
  const [fixing, setFixing] = useState<{ uid: string | null; add: DataSourceKind['type'] | null | 'pick' } | null>(
    null,
  );
  const declared = useMemo(() => doc.variables ?? [], [doc.variables]);
  // Picks of values a variable no longer offers are dropped by the query that loads its choices.
  const variables = useMemo(() => effectiveVariables(declared, picks.values, loaded), [declared, picks.values, loaded]);
  const range = picks.range ?? doc.range ?? DEFAULT_RANGE;
  const refreshText = picks.refresh ?? doc.refresh ?? null;
  const refresh = refreshText && refreshText !== 'off' ? parseDuration(refreshText) : null;

  // A query variable's choices, read again when a variable its query uses changes.
  const queryVars = variables.filter((v) => v.type === 'query' && v.query);
  const inputs = JSON.stringify([
    project.sources,
    doc.datasources,
    range,
    tick,
    queryVars.map((v) => [v.name, v.query, v.datasource, v.regex]),
    variables.filter((v) => v.type !== 'query').map((v) => [v.name, v.current]),
    queryVars.map((v) => [v.name, v.current]),
  ]);
  useEffect(() => {
    let gone = false;
    for (const v of queryVars) {
      const resolved = resolveSource(project, doc, v.datasource);
      if (!resolved.ok) {
        setErrors((e) => ({ ...e, [v.name]: resolved.text }));
        continue;
      }
      api
        .metricsVariableOptions(
          project.id,
          {
            source: resolved.run.source ?? null,
            grafana: resolved.run.grafana ?? null,
            dsType: resolved.run.dsType ?? null,
          },
          v.query ?? '',
          v.regex ?? null,
          variables.filter((o) => o.name !== v.name),
          range,
        )
        .then(
          (options) => {
            if (gone) return;
            setLoaded((l) => (JSON.stringify(l[v.name]) === JSON.stringify(options) ? l : { ...l, [v.name]: options }));
            setErrors((e) => {
              const { [v.name]: _gone, ...rest } = e;
              return rest;
            });
          },
          (e: unknown) => !gone && setErrors((x) => ({ ...x, [v.name]: errorMessage(e) })),
        );
    }
    return () => {
      gone = true;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `inputs` stands for what the queries read
  }, [inputs]);

  const monitoring: Monitoring = {
    doc,
    variables,
    range,
    refresh,
    tick,
    onFix: (r) => {
      if (r.reason === 'noSources') setFixing({ uid: null, add: 'pick' });
      else setFixing({ uid: r.entry?.uid ?? null, add: null });
    },
  };
  return {
    monitoring,
    picks,
    errors,
    fixing,
    setFixing,
    pickRange: (next: string) => setPicks((p) => ({ ...p, range: next })),
    pickRefresh: (next: string) => setPicks((p) => ({ ...p, refresh: next })),
    pickValues: (name: string, values: string[]) =>
      setPicks((p) => ({ ...p, values: { ...p.values, [name]: values } })),
    reload: () => setTick((t) => t + 1),
  };
}

/** The bar at the top of a page with monitoring blocks: variables on the left, the window and Refresh on the right. */
export function MonitoringBar({
  project,
  doc,
  state,
}: {
  project: Project;
  doc: PageDoc;
  state: ReturnType<typeof useMonitoringState>;
}) {
  const { monitoring, picks, errors } = state;
  const ranges = [...new Set([...RANGES, doc.range ?? DEFAULT_RANGE, monitoring.range])];
  const unmapped = (doc.datasources ?? []).filter((d) => !resolveEntry(project, doc, d).ok).length;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 pl-1">
      {monitoring.variables
        .filter((v) => !v.hide)
        .map((v) => (
          <VariablePicker
            key={v.name}
            variable={v}
            error={errors[v.name] ?? null}
            onPick={(values) => state.pickValues(v.name, values)}
          />
        ))}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {(doc.datasources ?? []).length > 0 && (
          <Button
            variant="ghost"
            onClick={() => state.setFixing({ uid: null, add: null })}
            title="Which of the project’s sources reads each data source the page names"
          >
            {unmapped > 0 ? <WarningIcon className="text-warning" /> : <DatabaseIcon />}
            {unmapped > 0 ? `${unmapped} unmapped` : 'Sources'}
          </Button>
        )}
        <Select
          aria-label="Time range"
          className="h-7"
          value={monitoring.range}
          onChange={(e) => state.pickRange(e.target.value)}
        >
          {ranges.map((r) => (
            <option key={r} value={r}>
              {rangeLabel(r)}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Read again every"
          className="h-7"
          value={picks.refresh ?? doc.refresh ?? 'off'}
          onChange={(e) => state.pickRefresh(e.target.value)}
        >
          {[...new Set([...REFRESHES, doc.refresh ?? 'off'])].map((r) => (
            <option key={r} value={r}>
              {r === 'off' ? 'Auto-refresh off' : `Every ${r}`}
            </option>
          ))}
        </Select>
        <IconButton label="Read every block again" onClick={state.reload}>
          <ArrowClockwiseIcon />
        </IconButton>
      </div>
    </div>
  );
}

const resolveEntry = (project: Project, doc: PageDoc, entry: PageSource) => resolveSource(project, doc, entry.uid);

/** A variable's picker: a text box, or a list of its choices (several with All when it takes several). */
function VariablePicker({
  variable,
  error,
  onPick,
}: {
  variable: PageVariable;
  error: string | null;
  onPick: (values: string[]) => void;
}) {
  const label = variable.label || variable.name;
  if (variable.type === 'textbox')
    return (
      <label className="flex h-7 items-center overflow-hidden rounded-control border border-border text-[13px]">
        <span className="bg-hover/60 px-2 leading-7 text-muted">{label}</span>
        <Input
          aria-label={label}
          className="h-7 w-28 rounded-none border-0"
          defaultValue={variable.current[0] ?? ''}
          onBlur={(e) => e.target.value !== (variable.current[0] ?? '') && onPick([e.target.value])}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      </label>
    );
  if (variable.type === 'constant') return null;
  return <ChoicePicker variable={variable} label={label} error={error} onPick={onPick} />;
}

function ChoicePicker({
  variable,
  label,
  error,
  onPick,
}: {
  variable: PageVariable;
  label: string;
  error: string | null;
  onPick: (values: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  const options = [
    ...(variable.includeAll ? [{ text: 'All', value: ALL }] : []),
    ...variable.options.filter((o) => !filter || o.text.toLowerCase().includes(filter.toLowerCase())),
  ];
  const pick = (value: string) => {
    const next = toggleValue(variable, value);
    onPick(next);
    if (!variable.multi) setOpen(false);
  };
  return (
    <div ref={root} className="relative">
      <button
        type="button"
        className="flex h-7 max-w-72 press items-center overflow-hidden rounded-control border border-border text-[13px] hover:border-border-strong"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={error ?? undefined}
      >
        <span className="bg-hover/60 px-2 leading-7 text-muted">{label}</span>
        <span className="flex min-w-0 items-center gap-1 px-2">
          {error && <WarningIcon className="size-3.5 shrink-0 text-warning" />}
          <span className="truncate">{displayValue(variable)}</span>
          <CaretDownIcon className="size-3 shrink-0 text-faint" />
        </span>
      </button>
      {open && (
        <div
          role="listbox"
          aria-multiselectable={variable.multi}
          className="glass absolute top-8 left-0 z-30 flex max-h-80 w-64 animate-lift flex-col rounded-plate p-[5px] text-[13px] glass-strong"
        >
          {variable.options.length > 8 && (
            <Input
              autoFocus
              aria-label={`Filter ${label}`}
              placeholder="Filter"
              className="mb-1 h-7"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          )}
          <div className="min-h-0 overflow-y-auto">
            {options.length === 0 && <p className="px-2 py-1.5 text-faint">{error ?? 'No choices.'}</p>}
            {options.map((o) => {
              const on = variable.current.includes(o.value);
              return (
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={on}
                  className="flex h-7 w-full items-center gap-2 rounded-[6px] px-2 text-left hover:bg-hover"
                  onClick={() => pick(o.value)}
                >
                  <span
                    className={`grid size-4 shrink-0 place-items-center ${variable.multi ? `rounded-[4px] border ${on ? 'border-accent bg-accent text-on-accent' : 'border-border-strong'}` : ''}`}
                  >
                    {on && <CheckIcon className="size-3" variant="bold" />}
                  </span>
                  <span className="truncate">{o.text}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The page's map: each data source its blocks name (a Grafana dashboard's), the project's source that reads it, and
 * through a Grafana source which of Grafana's own data sources. A source added here is mapped at once.
 */
export function SourceMapDialog({
  project,
  doc,
  focus,
  adding,
  onChange,
  onClose,
}: {
  project: Project;
  doc: PageDoc;
  /** The entry to show first. */
  focus: string | null;
  /** Opens with the dialog to add a source: of a kind, or picked. */
  adding: DataSourceKind['type'] | 'pick' | null;
  onChange: (datasources: PageSource[]) => void;
  onClose: () => void;
}) {
  const entries = doc.datasources ?? [];
  const sources = project.sources ?? [];
  const [adding_, setAdding] = useState<{ uid: string | null; type: DataSourceKind['type'] | null } | null>(
    adding ? { uid: focus, type: adding === 'pick' ? null : adding } : null,
  );
  const [lists, setLists] = useState<Record<string, GrafanaDatasource[] | string>>({});
  const grafanas = sources.filter((s) => s.type === 'grafana');
  useEffect(() => {
    for (const g of grafanas)
      api.grafanaDatasources(project.id, g.id).then(
        (list) => setLists((l) => ({ ...l, [g.id]: list })),
        (e: unknown) => setLists((l) => ({ ...l, [g.id]: errorMessage(e) })),
      );
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- read once a source changes
  }, [project.id, grafanas.map((g) => `${g.id}${g.url}`).join()]);
  const uses = (uid: string) =>
    doc.blocks
      .flatMap((b) => [b, ...b.items])
      .filter((b) => b.datasource === uid || (b.queries ?? []).some((q) => q.datasource === uid)).length;
  const set = (uid: string, patch: Partial<PageSource>) =>
    onChange(entries.map((e) => (e.uid === uid ? { ...e, ...patch } : e)));

  if (adding_)
    return (
      <AddSourceDialog
        project={project}
        type={adding_.type}
        onClose={() => (adding ? onClose() : setAdding(null))}
        onAdded={(_next, id) => {
          if (adding_.uid) set(adding_.uid, { source: id, grafanaUid: null });
          setAdding(null);
          if (adding && !adding_.uid) onClose();
        }}
      />
    );
  const ordered = focus
    ? [...entries.filter((e) => e.uid === focus), ...entries.filter((e) => e.uid !== focus)]
    : entries;
  return (
    <Dialog
      wide
      title="Data sources of the page"
      detail="Each data source its blocks name, read by one of the project’s sources."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={() => setAdding({ uid: null, type: null })}>
            Add a source…
          </Button>
          <Button onClick={onClose}>Done</Button>
        </>
      }
    >
      {entries.length === 0 && (
        <p className="text-[13px] text-muted">The page’s blocks read the project’s sources by name.</p>
      )}
      <ul className="flex flex-col divide-y divide-border rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]">
        {ordered.map((entry) => {
          const result = resolveSource(project, doc, entry.uid);
          const source = sources.find((s) => s.id === entry.source);
          const list = source?.type === 'grafana' ? lists[source.id] : undefined;
          const kind = directKind(entry.type);
          const n = uses(entry.uid);
          return (
            <li key={entry.uid} className="flex flex-col gap-2 px-3.5 py-3">
              <div className="flex items-baseline gap-2">
                <span className="truncate text-[13px] font-medium">{entry.name ?? entry.uid}</span>
                <span className="text-xs text-muted">{typeLabel(entry.type)}</span>
                {entry.name && entry.name !== entry.uid && (
                  <code className="truncate text-[11px] text-faint">{entry.uid}</code>
                )}
                <span className="ml-auto shrink-0 text-xs text-faint">
                  {n} {n === 1 ? 'block' : 'blocks'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  aria-label={`Source for ${entry.name ?? entry.uid}`}
                  className="h-7 min-w-56"
                  value={entry.source ?? ''}
                  onChange={(e) => set(entry.uid, { source: e.target.value || null, grafanaUid: null })}
                >
                  <option value="">None yet</option>
                  {sources.map((s) => (
                    <option key={s.id} value={s.id} disabled={!canRun(s, entry.type)}>
                      {s.name} · {kindLabel(s.type)}
                      {canRun(s, entry.type) ? '' : ' (can’t run it)'}
                    </option>
                  ))}
                </Select>
                {source?.type === 'grafana' && (
                  <Select
                    aria-label="Grafana data source"
                    className="h-7 min-w-48"
                    value={entry.grafanaUid ?? (isRealUid(entry.uid) ? entry.uid : '')}
                    onChange={(e) => set(entry.uid, { grafanaUid: e.target.value || null })}
                  >
                    <option value="">Pick Grafana’s data source</option>
                    {isRealUid(entry.uid) && !Array.isArray(list) && <option value={entry.uid}>{entry.uid}</option>}
                    {Array.isArray(list) &&
                      list
                        .filter(
                          (d) => !entry.type || d.type === entry.type || typeLabel(d.type) === typeLabel(entry.type),
                        )
                        .map((d) => (
                          <option key={d.uid} value={d.uid}>
                            {d.name}
                            {d.isDefault ? ' (default)' : ''}
                          </option>
                        ))}
                  </Select>
                )}
                {kind && (
                  <Button variant="ghost" onClick={() => setAdding({ uid: entry.uid, type: kind })}>
                    Add a {typeLabel(entry.type)} source
                  </Button>
                )}
              </div>
              {!result.ok && <p className="text-xs text-muted">{result.text}</p>}
              {typeof list === 'string' && <p className="text-xs text-warning">{list}</p>}
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}

/** A block's queries as they run, or why they can't: each on its own source when it names one, else the block's. */
export function runPlan(project: Project, doc: Pick<PageDoc, 'datasources'> | null, block: ProfileBlock) {
  const queries = block.queries ?? [];
  const runs = [];
  for (const q of queries) {
    const resolved = resolveSource(project, doc, q.datasource ?? block.datasource);
    if (!resolved.ok) return { ok: false as const, problem: resolved };
    runs.push({ ...q, ...resolved.run });
  }
  return { ok: true as const, runs };
}

/** The window a block reads: its own, else the page's. */
export const blockRange = (block: ProfileBlock, monitoring: Monitoring | null) =>
  block.range ?? monitoring?.range ?? DEFAULT_RANGE;
