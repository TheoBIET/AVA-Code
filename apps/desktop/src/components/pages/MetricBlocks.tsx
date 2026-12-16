import { WarningIcon } from '@getnothing/icons';
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from 'react';

import { type MetricsAnswer, type MetricSeries, type ProfileBlock, type Project, api, errorMessage } from '@/lib/api';
import {
  COLOR_VAR,
  DEFAULT_RANGE,
  formatValue,
  gaugeShare,
  labelColumns,
  parseDuration,
  rangeLabel,
  reduceSeries,
  thresholdColor,
  unfilledVariables,
} from '@/lib/metrics';

import { Title } from '../profile/ProfileKit';

/** A line a series, in the fixed order Home's charts use; past five they come round again. */
const SERIES = [
  'var(--color-accent)',
  'var(--color-series-2)',
  'var(--color-series-3)',
  'var(--color-series-4)',
  'var(--color-series-5)',
];
const lineOf = (i: number) => SERIES[i % SERIES.length] ?? SERIES[0];

type Props = { block: ProfileBlock; project: Project; editing: boolean };

const FALLBACK_TITLES: Partial<Record<ProfileBlock['kind'], string>> = {
  metricSeries: 'Time series',
  metricStat: 'Stat',
  metricGauge: 'Gauge',
  metricTable: 'Table',
};

/** A page's monitoring block: the project's metrics source's series as a chart, a stat, a gauge or a table. */
export function MetricBlock({ block, project, editing }: Props) {
  const table = block.kind === 'metricTable';
  const root = useRef<HTMLDivElement>(null);
  const { answer, error, loading } = useMetrics(project, block, table, editing, root);
  const title = block.title ?? FALLBACK_TITLES[block.kind] ?? 'Metric';
  const range = block.range ?? DEFAULT_RANGE;
  let problem = error;
  if (!project.metrics) problem = `No metrics source yet: set one in Settings › ${project.name} › Metrics source.`;
  else if ((block.queries ?? []).length === 0) problem = 'No query yet: add one in the block’s settings.';
  const body = () => {
    if (problem) return <Problem text={problem} />;
    if (!answer)
      return <p className="grid flex-1 place-items-center text-xs text-faint">{loading ? 'Reading…' : ''}</p>;
    if (answer.series.length === 0)
      return <Problem text={answer.errors[0] ?? 'No data in this window.'} quiet={answer.errors.length === 0} />;
    switch (block.kind) {
      case 'metricStat':
        return <Stat block={block} answer={answer} />;
      case 'metricGauge':
        return <Gauge block={block} answer={answer} />;
      case 'metricTable':
        return <Table block={block} answer={answer} />;
      default:
        return <Chart block={block} answer={answer} />;
    }
  };
  const partial = answer && answer.series.length > 0 && answer.errors.length > 0 ? answer.errors.join(' ') : null;
  // Some queries failed: a warning says which; else when a chart or a table reads its values.
  let aside: ReactNode;
  if (partial)
    aside = (
      <span title={partial} className="text-warning">
        <WarningIcon className="inline size-3.5" />
      </span>
    );
  else if (block.kind === 'metricSeries' || table)
    aside = (
      <span title={block.refresh ? `Reads again every ${block.refresh}` : undefined}>
        {table ? 'Now' : rangeLabel(range)}
      </span>
    );
  return (
    <div ref={root} className={`flex h-full min-h-0 flex-col gap-1.5 ${table ? 'px-4 pt-3.5 pb-2' : ''}`}>
      <Title aside={aside}>{title}</Title>
      {body()}
    </div>
  );
}

function Problem({ text, quiet = false }: { text: string; quiet?: boolean }) {
  return (
    <p
      className={`flex flex-1 items-center justify-center gap-1.5 overflow-hidden px-2 text-center text-xs ${quiet ? 'text-faint' : 'text-muted'}`}
      title={text}
    >
      {!quiet && <WarningIcon className="size-3.5 shrink-0 text-warning" />}
      <span className="line-clamp-3">{text}</span>
    </p>
  );
}

/**
 * Reads a block's queries, and again every `refresh` while the page shows and is not being arranged: not while the
 * window is hidden, nor while the block is off screen (another project's or view's, kept mounted but not displayed).
 */
function useMetrics(
  project: Project,
  block: ProfileBlock,
  instant: boolean,
  editing: boolean,
  root: RefObject<HTMLElement | null>,
) {
  const [answer, setAnswer] = useState<MetricsAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const queries = useMemo(() => block.queries ?? [], [block.queries]);
  const key = JSON.stringify([project.id, project.metrics?.url, queries, block.range, instant, block.w]);
  const refresh = block.refresh ? parseDuration(block.refresh) : null;
  useEffect(() => {
    if (!project.metrics || queries.length === 0) return;
    const unfilled = [...new Set(queries.flatMap((q) => unfilledVariables(q.expr)))];
    if (unfilled.length > 0) {
      setError(
        `${unfilled.map((v) => `$${v}`).join(', ')} ${unfilled.length === 1 ? 'is a dashboard variable' : 'are dashboard variables'} without a value: write ${unfilled.length === 1 ? 'its value' : 'their values'} in the query.`,
      );
      return;
    }
    let gone = false;
    const read = (tick: boolean) => {
      if (document.hidden) return;
      // A block under a `display: none` view has no offset parent: its refresh waits until it shows again.
      if (tick && root.current && root.current.offsetParent === null) return;
      setLoading(true);
      api.metricsQuery(project.id, queries, block.range ?? null, instant, Math.max(60, block.w * 80)).then(
        (next) => {
          if (gone) return;
          setAnswer(next);
          setError(null);
          setLoading(false);
        },
        (e: unknown) => {
          if (gone) return;
          setError(errorMessage(e));
          setLoading(false);
        },
      );
    };
    read(false);
    const every = refresh && !editing ? Math.max(10, refresh) * 1000 : null;
    const timer = every ? window.setInterval(() => read(true), every) : null;
    return () => {
      gone = true;
      if (timer) window.clearInterval(timer);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for the queries, the window and the source
  }, [key, refresh, editing]);
  return { answer, error, loading };
}

/** The element's size, kept as it changes. */
function useSize<T extends Element>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const when = (at: number, span: number) => (span > 2 * 86_400_000 ? day.format(at) : time.format(at));

/** The series as lines over the window, the thresholds as dashed rules; hovering reads every series at that time. */
function Chart({ block, answer }: { block: ProfileBlock; answer: MetricsAnswer }) {
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const series = answer.series;
  const values = series.flatMap((s) => s.points.map((p) => p[1]).filter((v): v is number => v !== null));
  const steps = (block.thresholds ?? []).filter((t) => t.value !== null && t.value !== undefined);
  let lo = block.min ?? Math.min(...values, ...(values.length ? [] : [0]));
  let hi = block.max ?? Math.max(...values, ...(values.length ? [] : [1]));
  if (block.min === null || block.min === undefined) lo = Math.min(lo, 0);
  if (hi === lo) hi = lo + 1;
  const pad = { top: 16, bottom: 16, left: 4, right: 4 };
  const w = Math.max(0, width - pad.left - pad.right);
  const h = Math.max(0, height - pad.top - pad.bottom);
  const span = Math.max(1, answer.to - answer.from);
  const x = (at: number) => pad.left + ((at - answer.from) / span) * w;
  const y = (v: number) => pad.top + (1 - (v - lo) / (hi - lo)) * h;
  const path = (s: MetricSeries) => {
    let d = '';
    let open = false;
    for (const [at, v] of s.points) {
      if (v === null) {
        open = false;
        continue;
      }
      d += `${open ? 'L' : 'M'}${x(at).toFixed(1)},${y(v).toFixed(1)}`;
      open = true;
    }
    return d;
  };
  // The time under the pointer, and each series' point nearest to it.
  const at = hover === null ? null : answer.from + ((hover - pad.left) / Math.max(1, w)) * span;
  const nearest = (s: MetricSeries) => {
    if (at === null || s.points.length === 0) return null;
    let best = s.points[0];
    for (const p of s.points) if (best && Math.abs(p[0] - at) < Math.abs(best[0] - at)) best = p;
    return best ?? null;
  };
  const legend = series.slice(0, 6);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1">
      <div
        ref={ref}
        className="relative min-h-0 flex-1"
        onMouseMove={(e) => setHover(e.clientX - e.currentTarget.getBoundingClientRect().left)}
        onMouseLeave={() => setHover(null)}
      >
        {width > 0 && (
          <svg
            width={width}
            height={height}
            className="absolute inset-0 overflow-visible"
            role="img"
            aria-label="Time series"
          >
            <line x1={pad.left} x2={pad.left + w} y1={y(lo)} y2={y(lo)} className="stroke-border" />
            {steps.map((t) =>
              t.value !== null && t.value !== undefined && t.value >= lo && t.value <= hi ? (
                <line
                  key={`${t.value}${t.color}`}
                  x1={pad.left}
                  x2={pad.left + w}
                  y1={y(t.value)}
                  y2={y(t.value)}
                  stroke={COLOR_VAR[t.color]}
                  strokeDasharray="3 3"
                  strokeOpacity={0.7}
                />
              ) : null,
            )}
            {series.map((s, i) => (
              <path
                key={`${s.query}:${s.name}:${i}`}
                d={path(s)}
                fill="none"
                stroke={lineOf(i)}
                strokeWidth={1.5}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            ))}
            {hover !== null && hover >= pad.left && hover <= pad.left + w && (
              <line x1={hover} x2={hover} y1={pad.top} y2={pad.top + h} className="stroke-border-strong" />
            )}
            <text x={pad.left} y={10} className="num fill-faint text-[10px]">
              {formatValue(hi, block.unit, block.decimals)}
            </text>
            <text x={pad.left} y={height - 3} className="num fill-faint text-[10px]">
              {when(answer.from, span)}
            </text>
            <text x={pad.left + w} y={height - 3} textAnchor="end" className="num fill-faint text-[10px]">
              {when(answer.to, span)}
            </text>
          </svg>
        )}
        {at !== null && hover !== null && hover >= pad.left && hover <= pad.left + w && (
          <div
            className="glass pointer-events-none absolute top-1 z-10 flex max-w-64 flex-col gap-0.5 rounded-control px-2.5 py-1.5 text-xs shadow-lg"
            style={hover > width / 2 ? { right: width - hover + 8 } : { left: hover + 8 }}
          >
            <span className="num text-faint">{when(at, 0)}</span>
            {series.slice(0, 8).map((s, i) => (
              <span key={`${s.query}:${s.name}:${i}`} className="flex items-center gap-1.5">
                <span className="size-2 shrink-0 rounded-full" style={{ background: lineOf(i) }} />
                <span className="min-w-0 flex-1 truncate text-muted">{s.name}</span>
                <span className="num text-foreground">{formatValue(nearest(s)?.[1], block.unit, block.decimals)}</span>
              </span>
            ))}
          </div>
        )}
      </div>
      {series.length > 1 && (
        <ul className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted">
          {legend.map((s, i) => (
            <li key={`${s.query}:${s.name}:${i}`} className="flex max-w-40 items-center gap-1" title={s.name}>
              <span className="size-2 shrink-0 rounded-full" style={{ background: lineOf(i) }} />
              <span className="truncate">{s.name}</span>
            </li>
          ))}
          {series.length > legend.length && <li className="text-faint">+{series.length - legend.length} more</li>}
        </ul>
      )}
    </div>
  );
}

/** One number from the first series, coloured by the thresholds, with its trend over the window beneath. */
function Stat({ block, answer }: { block: ProfileBlock; answer: MetricsAnswer }) {
  const first = answer.series[0];
  const value = reduceSeries(first, block.reduce);
  const color = thresholdColor(value, block.thresholds);
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const points = (first?.points ?? []).filter((p): p is [number, number] => p[1] !== null);
  const values = points.map((p) => p[1]);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const spark =
    points.length > 1 && width > 0
      ? points
          .map(
            ([at, v], i) =>
              `${i === 0 ? 'M' : 'L'}${(((at - answer.from) / Math.max(1, answer.to - answer.from)) * width).toFixed(1)},${(
                height -
                2 -
                ((v - lo) / (hi - lo || 1)) * (height - 4)
              ).toFixed(1)}`,
          )
          .join('')
      : '';
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-between gap-1">
      <span
        className="num truncate text-[28px] leading-none font-semibold tracking-[-0.025em]"
        style={color ? { color: COLOR_VAR[color] } : undefined}
        title={answer.series.length > 1 ? `${first?.name} (of ${answer.series.length} series)` : first?.name}
      >
        {formatValue(value, block.unit, block.decimals)}
      </span>
      <div ref={ref} className="h-7 min-h-0">
        {spark && (
          <svg width={width} height={height} aria-hidden>
            <path
              d={spark}
              fill="none"
              stroke={color ? COLOR_VAR[color] : 'var(--color-accent)'}
              strokeOpacity={0.6}
              strokeWidth={1.5}
            />
          </svg>
        )}
      </div>
    </div>
  );
}

/** A value on an arc from min to max, the arc in its threshold's colour, the steps as ticks on the track. */
function Gauge({ block, answer }: { block: ProfileBlock; answer: MetricsAnswer }) {
  const value = reduceSeries(answer.series[0], block.reduce);
  const color = thresholdColor(value, block.thresholds);
  const share = gaugeShare(value, block.min, block.max);
  const r = 40;
  const arc = Math.PI * r;
  const point = (s: number) => {
    const angle = Math.PI * (1 - s);
    return [50 + r * Math.cos(angle), 50 - r * Math.sin(angle)] as const;
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-end">
      <svg viewBox="0 0 100 56" className="h-full max-h-28 w-full" role="img" aria-label="Gauge">
        <path
          d={`M10,50 A${r},${r} 0 0 1 90,50`}
          fill="none"
          className="stroke-hover"
          strokeWidth={8}
          strokeLinecap="round"
        />
        <path
          d={`M10,50 A${r},${r} 0 0 1 90,50`}
          fill="none"
          stroke={color ? COLOR_VAR[color] : 'var(--color-accent)'}
          strokeWidth={8}
          strokeLinecap="round"
          strokeDasharray={`${share * arc} ${arc}`}
        />
        {(block.thresholds ?? []).map((t) => {
          if (t.value === null || t.value === undefined) return null;
          const s = gaugeShare(t.value, block.min, block.max);
          if (s <= 0 || s >= 1) return null;
          const [px, py] = point(s);
          return <circle key={`${t.value}${t.color}`} cx={px} cy={py} r={1.6} fill={COLOR_VAR[t.color]} />;
        })}
        <text x="50" y="47" textAnchor="middle" className="num fill-foreground text-[13px] font-semibold">
          {formatValue(value, block.unit, block.decimals)}
        </text>
      </svg>
      <div className="num flex w-full justify-between px-1 text-[10px] text-faint">
        <span>{formatValue(block.min ?? 0, block.unit, block.decimals)}</span>
        <span>{formatValue(block.max ?? 100, block.unit, block.decimals)}</span>
      </div>
    </div>
  );
}

/** The series now, a row each: their labels and value, the largest first. */
function Table({ block, answer }: { block: ProfileBlock; answer: MetricsAnswer }) {
  const columns = labelColumns(answer.series);
  const rows = answer.series
    .map((s) => ({ s, value: s.points.at(-1)?.[1] ?? null }))
    .sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity));
  const useName = columns.length === 0;
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="w-full text-left text-[13px]">
        <thead className="sticky top-0 bg-panel text-xs text-faint">
          <tr>
            {useName ? <th className="py-1 pr-3 font-normal">Series</th> : null}
            {columns.map((c) => (
              <th key={c} className="py-1 pr-3 font-normal">
                {c}
              </th>
            ))}
            <th className="py-1 text-right font-normal">Value</th>
          </tr>
        </thead>
        <tbody className="[&>tr+tr]:shadow-[0_-1px_0_var(--color-border)]">
          {rows.map(({ s, value }, i) => {
            const color = thresholdColor(value, block.thresholds);
            return (
              <tr key={`${s.query}:${s.name}:${i}`} className="h-8">
                {useName ? <td className="max-w-60 truncate pr-3">{s.name}</td> : null}
                {columns.map((c) => (
                  <td key={c} className="max-w-48 truncate pr-3 text-muted" title={s.labels[c]}>
                    {s.labels[c] ?? ''}
                  </td>
                ))}
                <td className="num text-right" style={color ? { color: COLOR_VAR[color] } : undefined}>
                  {formatValue(value, block.unit, block.decimals)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
