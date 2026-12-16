import type { MetricSeries, MetricTable, RunQuery } from './api';

/**
 * The demo's PostgreSQL (`pnpm dev:web`): believable rows for a SQL query, read from its select list. A time column
 * (`$__timeGroupAlias`, `AS "time"`) and value columns make series, a `metric` column names them as Grafana's long
 * format does; anything else is a table whose columns take values from their names (an order's id, a channel, an
 * amount in euros, a time). The same query answers the same from one read to the next.
 */

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}

function wave(seed: number, at: number, base: number, swing: number): number {
  const hours = at / 3_600_000;
  const daily = Math.sin((hours / 24) * 2 * Math.PI + seed * 6);
  const noise = (hash(`${seed}:${Math.round(at / 60_000)}`) - 0.5) * 0.3;
  return Math.max(0, base * (1 + swing * (daily + noise)));
}

/** The words a text column picks its values from, by its name. */
const WORDS: [RegExp, string[]][] = [
  [/lasterror/, ['INGEST: checksum mismatch', 'ARCHIVE: tape library busy', 'CATALOG: STAC item rejected']],
  [/channel/, ['web', 'ios', 'android', 'pos']],
  [/region/, ['eu-west', 'eu-central', 'us-east']],
  [/decline|reason|cause|error/, ['insufficient_funds', 'card_declined', 'expired_card', 'authentication_required']],
  [/status|state/, ['paid', 'pending', 'failed', 'refunded']],
  [/method|provider/, ['card', 'apple_pay', 'paypal', 'klarna']],
  [/country/, ['FR', 'DE', 'NL', 'SE', 'US']],
  [/collection/, ['S2_MSIL1C', 'S1_GRD', 'S3_OLCI']],
  [/platform|mission|product_type|acronym/, ['Sentinel-1', 'Sentinel-2', 'Sentinel-3', 'Landsat 9']],
  [/chain/, ['INGEST', 'ARCHIVE', 'CATALOG']],
  [/product/, ['S2B_MSIL1C_20261216T103329', 'S1A_IW_GRDH_20261216T054112', 'S3A_OL_1_EFR_20261216T091045']],
];

const TEXT =
  /(^|_)(metric|id|name|code|email|customer|order|sku|channel|region|reason|cause|status|state|method|provider|country|collection|decline|error|message|text|platform|mission|chain|product|type|month)($|_)/;
const TIME = /(^time$|_at$|^at$|date|day|when|^ts$|^(started|ended|updated|created)$)/;

type Column = { name: string; expr: string; kind: 'time' | 'number' | 'string' };

/** The select list's columns: each one's name (its alias, else its last word) and what it holds. */
export function columnsOf(sql: string): Column[] {
  const text = sql.replace(/--[^\n]*/g, ' ');
  // The outer query's SELECT: a `WITH`'s own are in parentheses.
  let level = 0;
  let start = -1;
  for (let i = 0; i < text.length && start < 0; i++) {
    const c = text[i];
    if (c === '(') level++;
    else if (c === ')') level--;
    else if (level === 0 && /^select\b/i.test(text.slice(i, i + 7)) && !/\w/.test(text[i - 1] ?? '')) start = i;
  }
  if (start < 0) return [];
  let depth = 0;
  let end = text.length;
  const items: string[] = [];
  let from = start + 'select'.length;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && c === ',') {
      items.push(text.slice(from, i));
      from = i + 1;
    } else if (depth === 0 && /^\sfrom\s/i.test(text.slice(i, i + 6))) {
      end = i;
      break;
    }
  }
  items.push(text.slice(from, end));
  return items
    .map((item) => item.trim())
    .filter(Boolean)
    .map((expr) => {
      if (/\$__timeGroup(Alias)?\(/.test(expr) && !/\bas\b/i.test(expr.replace(/\$__timeGroup(Alias)?\([^)]*\)/, '')))
        return { name: 'time', expr, kind: 'time' as const };
      const alias = /\bas\s+"?([\w ]+?)"?\s*$/i.exec(expr)?.[1] ?? /([A-Za-z_]\w*)"?\s*$/.exec(expr)?.[1] ?? 'value';
      const lower = alias.toLowerCase();
      let kind: Column['kind'] = 'number';
      if (TIME.test(lower)) kind = 'time';
      // Text, a quoted literal, a date written out (`to_char`) or texts put together (`||`).
      else if (TEXT.test(lower) || /^'.*'$/.test(expr) || /\bto_char\s*\(|\|\|/i.test(expr)) kind = 'string';
      if (
        /\b(count|sum|avg|min|max|percentile_cont|round)\s*\(/i.test(expr) &&
        !TIME.test(lower) &&
        !/\|\||\bto_char\s*\(/i.test(expr)
      )
        kind = 'number';
      // The latest or the first of a time is a time.
      const of = /\b(?:max|min)\s*\(\s*"?(\w+)"?\s*\)/i.exec(expr)?.[1];
      if (of && TIME.test(of.toLowerCase())) kind = 'time';
      return { name: alias, expr, kind };
    });
}

/** The level a number column's values sit at, by its name. */
function levelOf(name: string): { base: number; swing: number; decimals: number } {
  const n = name.toLowerCase();
  if (/revenue|amount|eur|total_paid|gmv/.test(n))
    return { base: n.includes('revenue') ? 18_400 : 64, swing: 0.4, decimals: 2 };
  if (/success|ratio|rate|share|pct/.test(n)) return { base: 0.972, swing: 0.012, decimals: 4 };
  if (/duration|seconds|latency|p95|p50|mean/.test(n))
    return { base: n.includes('p95') ? 3.4 : 1.6, swing: 0.3, decimals: 2 };
  if (/minutes|age/.test(n)) return { base: 42, swing: 0.4, decimals: 0 };
  if (/stuck|failed|errors|refund/.test(n)) return { base: 3, swing: 0.8, decimals: 0 };
  if (/orders|count|items|paid|value/.test(n))
    return { base: n.includes('orders') ? 2_840 : 46, swing: 0.45, decimals: 0 };
  return { base: 120, swing: 0.3, decimals: 0 };
}

/** The bucket a `$__timeGroup` asks for, in seconds; the window's step when it says `$__interval`. */
function bucketOf(sql: string, step: number): number {
  const literal = /\$__timeGroup(?:Alias)?\([^,]+,\s*'?(\d+)([smhd])'?/.exec(sql);
  // Rows a month or a day each, as a summary table keeps them.
  if (!literal && /\bmonth/i.test(sql)) return Math.max(step, 30 * 86_400);
  if (!literal && /\b(day|daily)\b/i.test(sql)) return Math.max(step, 86_400);
  if (!literal) return step;
  const size: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400 };
  return Math.max(step, Number(literal[1]) * (size[literal[2] ?? 's'] ?? 1));
}

function wordsFor(name: string, picked: string[] | null): string[] {
  if (picked?.length) return picked;
  const n = name.toLowerCase();
  return WORDS.find(([re]) => re.test(n))?.[1] ?? ['alpha', 'beta', 'gamma'];
}

/** A text cell: an order's id, a customer, a month, a ratio, a word from the column's list. */
function textCell(column: Column, row: number, seed: number, now: number): string {
  const { name, expr } = column;
  const n = name.toLowerCase();
  if (/month/.test(n) || /\bto_char\s*\([^)]*'YYYY-MM'/i.test(expr)) {
    const at = new Date(now);
    at.setUTCMonth(at.getUTCMonth() - row);
    return at.toISOString().slice(0, 7);
  }
  // `a || ' / ' || b`: so many of so many.
  if (/'\s*\/\s*'/.test(expr)) {
    const total = 4 + Math.floor(hash(`${expr}${row}`) * 6);
    return `${total - Math.floor(hash(`${seed}${row}`) * 2)} / ${total}`;
  }
  if (/order/.test(n)) return `HS-${String(48_213 - row * 7 - Math.floor(seed * 5)).padStart(6, '0')}`;
  if (/email|customer/.test(n)) return ['ines.m', 'jonas.b', 'lea.k', 'omar.s', 'sara.l'][row % 5] + '@example.com';
  const words = wordsFor(`${expr.toLowerCase()} ${n}`, null);
  return words[Math.floor(hash(`${name}${row}${seed}`) * words.length)] ?? words[0] ?? '';
}

/** A long table's series is its metric's value (and the column's when it has several), a wide one's its column. */
function seriesName(metric: string | null, column: string, columns: number): string {
  if (!metric) return column;
  return columns > 1 ? `${metric} ${column}` : metric;
}

/** A query's answer in the demo: series for a time series, else its rows. */
export function sampleSql(
  run: RunQuery,
  query: number,
  window: { from: number; to: number; step: number },
  table: boolean,
  picked: (name: string) => string[] | null,
): { series: MetricSeries[]; tables: MetricTable[] } {
  const columns = columnsOf(run.expr);
  const seed = hash(run.expr);
  const time = columns.find((c) => c.kind === 'time');
  const metric = columns.find((c) => c.name.toLowerCase() === 'metric');
  const values = columns.filter((c) => c.kind === 'number');
  const asTable = table || run.format === 'table' || !time || values.length === 0;
  if (!asTable && time) {
    const bucket = bucketOf(run.expr, window.step);
    const start = Math.ceil(window.from / 1000 / bucket) * bucket;
    const stamps: number[] = [];
    for (let t = start; t * 1000 <= window.to; t += bucket) stamps.push(t * 1000);
    // A long table: a series for each of the metric column's values (a variable's picks when it reads one).
    const variable = metric && /\b(\w+)\s+as\s+"?metric/i.exec(metric.expr)?.[1];
    const names = metric ? wordsFor(variable ?? metric.expr.toLowerCase(), variable ? picked(variable) : null) : [null];
    const series: MetricSeries[] = [];
    names.forEach((name, i) => {
      for (const column of values) {
        const level = levelOf(column.name);
        const share = names.length > 1 ? 1 / (i + 1.3) : 1;
        // A count per bucket follows the bucket's size; a level (a ratio, a duration) does not.
        const scale = /count|orders|paid|failed|value|items/.test(column.name) ? bucket / 1200 : 1;
        series.push({
          name: seriesName(name, column.name, values.length),
          query,
          labels: { ...(name ? { metric: name } : {}), __field: column.name },
          points: stamps.map((at) => [
            at,
            Number(
              // Long buckets drawn on a slower wave: months rise and fall over the year, not every day.
              wave(
                hash(`${seed}${name}${column.name}`),
                window.to - (window.to - at) * Math.min(1, 300 / bucket),
                level.base * share * scale,
                level.swing,
              ).toFixed(level.decimals),
            ),
          ]),
        });
      }
    });
    return { series, tables: [] };
  }
  // A summary (an aggregate without GROUP BY) is one row; a listing a page of rows.
  const one = /\b(count|sum|avg|max|min)\s*\(/i.test(run.expr) && !/\bgroup\s+by\b/i.test(run.expr);
  const rows = one ? 1 : Math.min(12, Number(/\blimit\s+(\d+)/i.exec(run.expr)?.[1] ?? 8));
  const tableColumns = columns.length > 0 ? columns : [{ name: 'value', expr: '', kind: 'number' as const }];
  const data = Array.from({ length: rows }, (_, r) =>
    tableColumns.map((c) => {
      if (c.kind === 'time') return Math.round(window.to - (r + hash(`${seed}${r}`)) * 9 * 60_000);
      if (c.kind === 'string') return textCell(c, r, seed, window.to);
      const level = levelOf(c.name);
      const v = wave(hash(`${seed}${c.name}${r}`), window.to - r * 3_600_000, level.base, level.swing * 0.5);
      return Number(v.toFixed(level.decimals));
    }),
  );
  const tableOut: MetricTable = {
    query,
    columns: tableColumns.map((c) => ({ name: c.name, kind: c.kind })),
    rows: data,
    truncated: false,
  };
  // A block that draws numbers takes a table of numbers as values now, as `metrics.rs` does.
  if (!table && tableColumns.every((c) => c.kind === 'number'))
    return {
      series: tableColumns.map((c, i) => ({
        name: c.name,
        query,
        labels: { __field: c.name },
        points: [[window.to, (data[0]?.[i] as number | undefined) ?? null]],
      })),
      tables: [],
    };
  return { series: [], tables: [tableOut] };
}

/** A query variable's choices in the demo, from what its query reads. */
export function sampleVariableOptions(query: string): { text: string; value: string }[] {
  const column = columnsOf(query)[0]?.name ?? /label_values\([^,)]*,?\s*(\w+)\)/.exec(query)?.[1] ?? query;
  const words =
    WORDS.find(([re]) => re.test(column.toLowerCase()) || re.test(query.toLowerCase()))?.[1] ??
    (/namespace/.test(query) ? ['checkout', 'payments', 'catalog'] : ['prod', 'staging']);
  return words.map((w) => ({ text: w, value: w }));
}
