import { PlusIcon, XIcon } from '@getnothing/icons';
import { useState } from 'react';

import type { MetricQuery, MetricThreshold, ProfileBlock, Project } from '@/lib/api';
import { COLOR_VAR, COLORS, DEFAULT_RANGE, RANGES, REDUCERS, REFRESHES, UNITS, rangeLabel } from '@/lib/metrics';

import { Section } from '../profile/ProfileInspector';
import { IconButton, Input, Select } from '../ui';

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

/** A monitoring block's settings: its PromQL queries, how its values read, its window and refresh, its thresholds. */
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
  if (!isMetric(block.kind)) return null;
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
  if (!ranges.includes(block.range ?? DEFAULT_RANGE)) ranges.push(block.range ?? DEFAULT_RANGE);
  const refreshes: string[] = [...REFRESHES];
  if (!refreshes.includes(block.refresh ?? 'off')) refreshes.push(block.refresh ?? 'off');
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
        {!project.metrics && (
          <p className="text-xs text-muted">
            The project has no metrics source yet: set it in Settings › {project.name} › Metrics source.
          </p>
        )}
        {queries.map((q, i) => (
          <div key={i} className="flex flex-col gap-1.5 rounded-control bg-well p-2">
            <div className="flex items-center gap-1.5">
              <Field
                aria-label={`Query ${i + 1}`}
                placeholder='sum(rate(http_requests_total{job="api"}[5m]))'
                className="min-w-0 flex-1 font-mono text-xs"
                spellCheck={false}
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
            <Field
              aria-label={`Legend of query ${i + 1}`}
              placeholder="Legend: {{label}}"
              className="text-xs"
              value={q.legend ?? ''}
              onCommit={(legend) => setQuery(i, { legend: legend.trim() || null })}
            />
          </div>
        ))}
        {draft && queries.length < 8 && (
          <div className="flex items-center gap-1.5 rounded-control bg-well p-2">
            <Field
              key={queries.length}
              aria-label={`Query ${queries.length + 1}`}
              placeholder='sum(rate(http_requests_total{job="api"}[5m]))'
              className="min-w-0 flex-1 font-mono text-xs"
              spellCheck={false}
              autoFocus={adding}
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
          PromQL, as in Grafana or Prometheus. $__rate_interval, $__interval and $__range are filled as Grafana fills
          them.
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
        {block.kind !== 'metricTable' && (
          <label className="flex items-center justify-between gap-3">
            <span className="text-[13px]">Time range</span>
            <Select
              value={block.range ?? DEFAULT_RANGE}
              onChange={(e) => onUpdate({ range: e.target.value === DEFAULT_RANGE ? null : e.target.value })}
              className="w-40"
            >
              {ranges.map((r) => (
                <option key={r} value={r}>
                  {rangeLabel(r)}
                </option>
              ))}
            </Select>
          </label>
        )}
        <label className="flex items-center justify-between gap-3">
          <span className="text-[13px]">Refresh</span>
          <Select
            value={block.refresh ?? 'off'}
            onChange={(e) => onUpdate({ refresh: e.target.value === 'off' ? null : e.target.value })}
            className="w-40"
          >
            {refreshes.map((r) => (
              <option key={r} value={r}>
                {r === 'off' ? 'Off' : `Every ${r}`}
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
