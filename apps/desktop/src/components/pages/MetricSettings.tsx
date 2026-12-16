import { PlusIcon, XIcon } from '@getnothing/icons';
import { useState } from 'react';

import type { FieldOverride, MetricQuery, MetricThreshold, ProfileBlock, Project } from '@/lib/api';
import { kindLabel, resolveSource, speaksSql, typeLabel } from '@/lib/dataSources';
import { COLOR_VAR, COLORS, RANGES, REDUCERS, REFRESHES, UNITS, rangeLabel } from '@/lib/metrics';

import { Section } from '../profile/ProfileInspector';
import { IconButton, Input, Select } from '../ui';
import { useMonitoring } from './Monitoring';
import { QueryEditor } from './QueryEditor';

const isMetric = (kind: ProfileBlock['kind']) =>
  kind === 'metricSeries' || kind === 'metricStat' || kind === 'metricGauge' || kind === 'metricTable';

/** A field that changes the block when it is left or Enter is pressed, not at each key: one undo step a change. */
function Field({
  value,
  onCommit,
  ...props
}: Omit<React.ComponentProps<typeof Input>, 'value' | 'onChange' | 'defaultValue'> & {
  value: string;
  onCommit: (value: string) => void;
}) {
  // A field holds one line: a query written on several shows them joined by spaces, and stays as written until edited.
  const shown = value.replace(/\s*\n\s*/g, ' ');
  const [draft, setDraft] = useState(shown);
  const [seen, setSeen] = useState(shown);
  if (shown !== seen) {
    setSeen(shown);
    setDraft(shown);
  }
  return (
    <Input
      {...props}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== shown && onCommit(draft)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') setDraft(shown);
      }}
    />
  );
}

const numberOr = (text: string): number | null => {
  const n = Number(text.trim());
  return text.trim() === '' || !Number.isFinite(n) ? null : n;
};

/** A monitoring block's settings: its source and queries (PromQL or SQL), how its values read, its window and
 * refresh, its thresholds, its fields. */
export function MetricBlockSettings({
  project,
  block,
  onUpdate,
}: {
  project: Project;
  block: ProfileBlock;
  onUpdate: (patch: Partial<ProfileBlock>) => void;
}) {
  // A new query is a field of its own until it has text: the backend drops an empty query from the block.
  const [adding, setAdding] = useState(false);
  const monitoring = useMonitoring();
  if (!isMetric(block.kind)) return null;
  const entries = monitoring?.doc.datasources ?? [];
  const sources = project.sources ?? [];
  const resolved = resolveSource(project, monitoring?.doc ?? null, block.datasource);
  const entry = entries.find((e) => e.uid === block.datasource);
  // SQL when the source is a database, or a Grafana data source of a SQL type.
  const sql = entry?.type
    ? speaksSql(entry.type)
    : resolved.ok && (resolved.source.type === 'postgres' || speaksSql(resolved.run.dsType ?? ''));
  const fields = block.fields ?? [];
  const setField = (i: number, patch: Partial<FieldOverride>) =>
    onUpdate({ fields: fields.map((f, at) => (at === i ? { ...f, ...patch } : f)) });
  const queries = block.queries ?? [];
  const draft = adding || queries.length === 0;
  const thresholds = block.thresholds ?? [];
  const setQuery = (i: number, patch: Partial<MetricQuery>) =>
    onUpdate({ queries: queries.map((q, at) => (at === i ? { ...q, ...patch } : q)) });
  const setThreshold = (i: number, patch: Partial<MetricThreshold>) =>
    onUpdate({ thresholds: thresholds.map((t, at) => (at === i ? { ...t, ...patch } : t)) });
  const units = UNITS.some((u) => u.id === (block.unit ?? ''))
    ? UNITS
    : [...UNITS, { id: block.unit ?? '', label: block.unit ?? '' }];
  const ranges: string[] = [...RANGES];
  if (block.range && !ranges.includes(block.range)) ranges.push(block.range);
  const refreshes: string[] = REFRESHES.filter((r) => r !== 'off');
  if (block.refresh && !refreshes.includes(block.refresh)) refreshes.push(block.refresh);
  const scalar = block.kind === 'metricStat' || block.kind === 'metricGauge';
  return (
    <>
      <Section
        title="Queries"
        aside={
          queries.length < 8 && !draft ? (
            <button
              type="button"
              className="flex items-center gap-1 hover:text-foreground"
              onClick={() => setAdding(true)}
            >
              <PlusIcon className="size-3.5" /> Add
            </button>
          ) : undefined
        }
      >
        <label className="flex items-center justify-between gap-3">
          <span className="text-[13px]">Source</span>
          <Select
            aria-label="Source"
            value={block.datasource ?? ''}
            onChange={(e) => onUpdate({ datasource: e.target.value || null })}
            className="w-48"
          >
            <option value="">{sources[0] ? `${sources[0].name} (the first)` : 'None yet'}</option>
            {entries.length > 0 && (
              <optgroup label="The page’s data sources">
                {entries.map((d) => (
                  <option key={d.uid} value={d.uid}>
                    {d.name ?? d.uid} · {typeLabel(d.type)}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="The project’s sources">
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} · {kindLabel(s.type)}
                </option>
              ))}
            </optgroup>
            {block.datasource && !entry && !sources.some((s) => s.id === block.datasource) && (
              <option value={block.datasource}>{block.datasource}</option>
            )}
          </Select>
        </label>
        {!resolved.ok && <p className="text-xs text-muted">{resolved.text}</p>}
        {queries.map((q, i) => (
          <div key={i} className="flex flex-col gap-1.5 rounded-control bg-well p-2">
            <div className="flex items-start gap-1.5">
              <QueryEditor
                label={`Query ${i + 1}`}
                sql={sql}
                placeholder={sql ? 'SELECT $__timeGroupAlias(created_at, $__interval), count(*) …' : 'sum(rate(…[5m]))'}
                value={q.expr}
                onCommit={(expr) => setQuery(i, { expr })}
              />
              <IconButton
                label="Remove the query"
                onClick={() => onUpdate({ queries: queries.filter((_, at) => at !== i) })}
              >
                <XIcon className="size-3.5" />
              </IconButton>
            </div>
            <div className="flex gap-1.5">
              <Field
                aria-label={`Legend of query ${i + 1}`}
                placeholder="Legend: {{label}}"
                className="min-w-0 flex-1 text-xs"
                value={q.legend ?? ''}
                onCommit={(legend) => setQuery(i, { legend: legend.trim() || null })}
              />
              {sql && (
                <Select
                  aria-label={`Format of query ${i + 1}`}
                  className="w-28 text-xs"
                  value={q.format ?? 'time_series'}
                  onChange={(e) => setQuery(i, { format: e.target.value === 'time_series' ? null : e.target.value })}
                >
                  <option value="time_series">Time series</option>
                  <option value="table">Table</option>
                </Select>
              )}
            </div>
          </div>
        ))}
        {draft && queries.length < 8 && (
          <div className="flex items-center gap-1.5 rounded-control bg-well p-2">
            <QueryEditor
              key={queries.length}
              label={`Query ${queries.length + 1}`}
              sql={sql}
              placeholder={sql ? 'SELECT $__timeGroupAlias(created_at, $__interval), count(*) …' : 'sum(rate(…[5m]))'}
              value=""
              onCommit={(expr) => {
                setAdding(false);
                if (expr.trim()) onUpdate({ queries: [...queries, { expr: expr.trim() }] });
              }}
            />
            {adding && (
              <IconButton label="Cancel the query" onClick={() => setAdding(false)}>
                <XIcon className="size-3.5" />
              </IconButton>
            )}
          </div>
        )}
        <p className="text-xs text-faint">
          {sql
            ? 'SQL, as in Grafana: $__timeFilter(col), $__timeGroupAlias(col, $__interval), $__timeFrom() and the page’s $variables are filled; a time column and value columns make series, a metric column names them.'
            : 'PromQL, as in Grafana or Prometheus. $__rate_interval, $__interval, $__range and the page’s $variables are filled as Grafana fills them.'}
        </p>
      </Section>

      <Section title="Display">
        <label className="flex items-center justify-between gap-3">
          <span className="text-[13px]">Unit</span>
          <Select
            value={block.unit ?? ''}
            onChange={(e) => onUpdate({ unit: e.target.value || null })}
            className="w-40"
          >
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.label}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex items-center justify-between gap-3">
          <span className="text-[13px]">Time range</span>
          <Select
            value={block.range ?? ''}
            onChange={(e) => onUpdate({ range: e.target.value || null })}
            className="w-40"
          >
            <option value="">The page’s</option>
            {ranges.map((r) => (
              <option key={r} value={r}>
                {rangeLabel(r)}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex items-center justify-between gap-3">
          <span className="text-[13px]">Refresh</span>
          <Select
            value={block.refresh ?? ''}
            onChange={(e) => onUpdate({ refresh: e.target.value || null })}
            className="w-40"
          >
            <option value="">The page’s</option>
            {refreshes.map((r) => (
              <option key={r} value={r}>
                Every {r}
              </option>
            ))}
          </Select>
        </label>
        {scalar && (
          <label className="flex items-center justify-between gap-3">
            <span className="text-[13px]">Value</span>
            <Select
              value={block.reduce ?? 'last'}
              onChange={(e) =>
                onUpdate({ reduce: REDUCERS.find((r) => r.id === e.target.value && r.id !== 'last')?.id ?? null })
              }
              className="w-40"
            >
              {REDUCERS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </Select>
          </label>
        )}
        <div className="grid grid-cols-3 gap-2">
          {(
            [
              ['min', 'Min'],
              ['max', 'Max'],
              ['decimals', 'Decimals'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex flex-col gap-1">
              <span className="text-xs text-muted">{label}</span>
              <Field
                inputMode="decimal"
                placeholder="Auto"
                value={block[key] === null || block[key] === undefined ? '' : String(block[key])}
                onCommit={(text) => {
                  const n = numberOr(text);
                  onUpdate({ [key]: key === 'decimals' && n !== null ? Math.max(0, Math.min(10, Math.round(n))) : n });
                }}
              />
            </label>
          ))}
        </div>
      </Section>

      <Section
        title="Fields"
        aside={
          fields.length < 50 ? (
            <button
              type="button"
              className="flex items-center gap-1 hover:text-foreground"
              onClick={() => onUpdate({ fields: [...fields, { name: '' }] })}
            >
              <PlusIcon className="size-3.5" /> Add
            </button>
          ) : undefined
        }
      >
        {fields.length === 0 && (
          <p className="text-xs text-muted">
            A series or a column by its name: renamed, in its own unit or colour, hidden.
          </p>
        )}
        {fields.map((f, i) => (
          // oxlint-disable-next-line no-array-index-key -- fields are edited in place, their names change
          <div key={i} className="flex flex-col gap-1.5 rounded-control bg-well p-2">
            <div className="flex items-center gap-1.5">
              <Field
                aria-label="Field name"
                placeholder="Name"
                className="min-w-0 flex-1 font-mono text-xs"
                value={f.name}
                onCommit={(name) => setField(i, { name: name.trim() })}
              />
              <span className="text-xs text-faint">→</span>
              <Field
                aria-label="Shown as"
                placeholder="Shown as"
                className="min-w-0 flex-1 text-xs"
                value={f.rename ?? ''}
                onCommit={(rename) => setField(i, { rename: rename.trim() || null })}
              />
              <IconButton
                label="Remove the field"
                onClick={() => onUpdate({ fields: fields.filter((_, at) => at !== i) })}
              >
                <XIcon className="size-3.5" />
              </IconButton>
            </div>
            <div className="flex items-center gap-1.5">
              <Select
                aria-label="Field unit"
                className="min-w-0 flex-1 text-xs"
                value={f.unit ?? ''}
                onChange={(e) => setField(i, { unit: e.target.value || null })}
              >
                <option value="">The block’s unit</option>
                {units
                  .filter((u) => u.id)
                  .concat(f.unit && !units.some((u) => u.id === f.unit) ? [{ id: f.unit, label: f.unit }] : [])
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.label}
                    </option>
                  ))}
              </Select>
              <Select
                aria-label="Field colour"
                className="w-24 text-xs"
                value={f.color ?? ''}
                onChange={(e) => setField(i, { color: COLORS.find((c) => c === e.target.value) ?? null })}
              >
                <option value="">Auto</option>
                {COLORS.map((c) => (
                  <option key={c} value={c}>
                    {c[0]?.toUpperCase()}
                    {c.slice(1)}
                  </option>
                ))}
              </Select>
              <label className="flex items-center gap-1 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={f.hidden ?? false}
                  onChange={(e) => setField(i, { hidden: e.target.checked })}
                />
                Hide
              </label>
            </div>
          </div>
        ))}
      </Section>

      <Section
        title="Thresholds"
        aside={
          thresholds.length < 10 ? (
            <button
              type="button"
              className="flex items-center gap-1 hover:text-foreground"
              onClick={() => {
                const last = thresholds.at(-1)?.value ?? 0;
                const next: MetricThreshold =
                  thresholds.length === 0 ? { color: 'green' } : { value: last + 10, color: 'red' };
                onUpdate({ thresholds: [...thresholds, next] });
              }}
            >
              <PlusIcon className="size-3.5" /> Add
            </button>
          ) : undefined
        }
      >
        {thresholds.length === 0 && (
          <p className="text-xs text-muted">A value takes the colour of the highest step it reaches.</p>
        )}
        {thresholds.map((t, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <span className="size-3 shrink-0 rounded-full" style={{ background: COLOR_VAR[t.color] }} />
            <Select
              aria-label="Colour"
              value={t.color}
              onChange={(e) => setThreshold(i, { color: COLORS.find((c) => c === e.target.value) ?? t.color })}
              className="w-28"
            >
              {COLORS.map((c) => (
                <option key={c} value={c}>
                  {c[0]?.toUpperCase()}
                  {c.slice(1)}
                </option>
              ))}
            </Select>
            {t.value === null || t.value === undefined ? (
              <span className="min-w-0 flex-1 px-2 text-xs text-muted">Base</span>
            ) : (
              <Field
                aria-label="From"
                inputMode="decimal"
                className="min-w-0 flex-1"
                value={String(t.value)}
                onCommit={(text) => setThreshold(i, { value: numberOr(text) ?? t.value })}
              />
            )}
            <IconButton
              label="Remove the step"
              onClick={() => onUpdate({ thresholds: thresholds.filter((_, at) => at !== i) })}
            >
              <XIcon className="size-3.5" />
            </IconButton>
          </div>
        ))}
      </Section>
    </>
  );
}
