import { type AgentKind, AGENT_NAMES, Input, ProviderIcon, Reveal, Skeleton } from '@ava/ui';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Bot,
  CircleDollarSign,
  CirclePause,
  Cpu,
  Database,
  FolderKanban,
  Repeat,
  User,
  X,
} from 'lucide-react';
import { type ReactNode, useMemo, useRef } from 'react';

import { api, type UsageRow } from '../api';
import { daysBetween, formatCost, formatShortDay, formatTokens, formatWhole, lastDays } from '../format';
import { useData } from '../live';
import { agentKind } from '../parts/Activity';
import { CostChart, costDays, ShareBar } from '../parts/CostChart';
import {
  Avatar,
  ColumnHead,
  Empty,
  ErrorNote,
  FilterSelect,
  Kpi,
  KpiSkeleton,
  PageHeader,
  Plate,
  ProjectMark,
  Segmented,
} from '../parts/kit';
import { href, Link, navigate, paths, useLocation } from '../router';

type Period = '7' | '30' | '90' | 'custom';
const FILTERS = ['project', 'login', 'agent', 'model'] as const;
type Filter = (typeof FILTERS)[number];

/** Tokens and estimated cost, filtered by period, project, person, agent and model; the filters live in the URL. */
export function Costs() {
  const { search } = useLocation();
  const period: Period = (['7', '30', '90', 'custom'] as const).find((p) => p === search.get('period')) ?? '30';
  const today = lastDays(1)[0] ?? '';
  const fallback = lastDays(30);
  const from =
    period === 'custom' ? (search.get('from') ?? fallback[0] ?? today) : (lastDays(Number(period))[0] ?? today);
  const to = period === 'custom' ? (search.get('to') ?? today) : today;
  const filters: Record<Filter, string> = {
    project: search.get('project') ?? '',
    login: search.get('login') ?? '',
    agent: search.get('agent') ?? '',
    model: search.get('model') ?? '',
  };

  const query = { from, to, ...filters };
  const { data, error, reload, stale } = useData(`costs:${JSON.stringify(query)}`, () => api.costs(query));
  const people = useData('people', api.people);

  // Models seen so far, so the model menu keeps its choices while one model filters the rows.
  const models = useRef(new Set<string>());
  for (const row of data?.rows ?? []) models.current.add(row.model);

  function set(changes: Record<string, string | null>) {
    const next: Record<string, string | null> = {
      period: period === '30' ? null : period,
      from: period === 'custom' ? from : null,
      to: period === 'custom' ? to : null,
      ...filters,
      ...changes,
    };
    if (next.period !== 'custom') {
      next.from = null;
      next.to = null;
    }
    navigate(href(paths.costs, next), { replace: true });
  }

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const range = useMemo(() => daysBetween(from, to), [from, to]);
  const days = useMemo(() => costDays(range, rows), [range, rows]);
  const totals = useMemo(() => sum(rows), [rows]);
  const projectName = (id: string) => data?.projects.find((p) => p.id === id)?.name ?? 'Deleted project';
  const filtered = FILTERS.some((f) => filters[f] !== '');

  return (
    <>
      <PageHeader
        title="Costs"
        subtitle="Tokens and estimated cost of the agents in shared projects, at API prices: what the work would cost on the API, not what a subscription bills."
      />

      <div className="sticky top-0 z-10 -mx-2 mb-4 px-2 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="Period"
            value={period}
            onChange={(p) => set({ period: p === '30' ? null : p, ...(p === 'custom' ? { from, to } : {}) })}
            options={[
              { id: '7', label: '7 days' },
              { id: '30', label: '30 days' },
              { id: '90', label: '90 days' },
              { id: 'custom', label: 'Range' },
            ]}
          />
          {period === 'custom' && (
            <span className="flex items-center gap-1.5 text-xs text-muted">
              <Input
                type="date"
                aria-label="From"
                value={from}
                max={to}
                onChange={(e) => e.target.value && set({ from: e.target.value })}
                className="h-7 w-[132px] px-2 text-xs"
              />
              to
              <Input
                type="date"
                aria-label="To"
                value={to}
                min={from}
                max={today}
                onChange={(e) => e.target.value && set({ to: e.target.value })}
                className="h-7 w-[132px] px-2 text-xs"
              />
            </span>
          )}
          <span className="mx-1 h-4 w-px bg-border-strong" aria-hidden="true" />
          <FilterSelect
            label="Project"
            icon={FolderKanban}
            active={filters.project !== ''}
            value={filters.project}
            onChange={(e) => set({ project: e.target.value || null })}
          >
            <option value="">All projects</option>
            {(data?.projects ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect
            label="Person"
            icon={User}
            active={filters.login !== ''}
            value={filters.login}
            onChange={(e) => set({ login: e.target.value || null })}
          >
            <option value="">Everyone</option>
            {[...new Set([...(people.data?.people ?? []).map((p) => p.login), filters.login].filter(Boolean))]
              .sort()
              .map((login) => (
                <option key={login} value={login}>
                  {login}
                </option>
              ))}
          </FilterSelect>
          <FilterSelect
            label="Agent"
            icon={Bot}
            active={filters.agent !== ''}
            value={filters.agent}
            onChange={(e) => set({ agent: e.target.value || null })}
          >
            <option value="">All agents</option>
            <option value="claude">Claude Code</option>
            <option value="codex">Codex</option>
          </FilterSelect>
          <FilterSelect
            label="Model"
            icon={Cpu}
            active={filters.model !== ''}
            value={filters.model}
            onChange={(e) => set({ model: e.target.value || null })}
          >
            <option value="">All models</option>
            {[...new Set([...models.current, filters.model].filter(Boolean))].sort().map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </FilterSelect>
          {filtered && (
            <button
              type="button"
              onClick={() => set({ project: null, login: null, agent: null, model: null })}
              className="inline-flex h-7 press items-center gap-1 rounded-control px-2 text-xs font-medium text-muted hover:bg-hover hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden="true" />
              Clear
            </button>
          )}
          <span className="num ml-auto text-xs text-faint">
            {formatShortDay(from)} – {formatShortDay(to)}
          </span>
        </div>
      </div>

      {data && !data.collects && (
        <div className="mb-4 flex items-center gap-3 rounded-plate bg-warning/10 px-4 py-3 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-warning)_25%,transparent)]">
          <CirclePause className="size-4 shrink-0 text-warning" aria-hidden="true" />
          <p className="min-w-0 flex-1">
            <span className="font-medium">Usage collection is off.</span>{' '}
            <span className="text-muted">AVA sends nothing new; what was collected before stays below.</span>
          </p>
          <Link to={paths.settings} className="text-xs font-medium text-accent-text hover:underline">
            Settings ›
          </Link>
        </div>
      )}

      {error && !data && <ErrorNote message={error} onRetry={reload} />}
      {!data && !error && <CostsSkeleton />}
      {data && (
        <div className={`flex flex-col gap-4 transition-opacity duration-200 ${stale ? 'opacity-60' : ''}`}>
          <Reveal className="grid grid-cols-[repeat(auto-fit,minmax(176px,1fr))] gap-3">
            <Kpi
              icon={CircleDollarSign}
              label="Estimated cost"
              value={formatCost(totals.cost)}
              detail={`${formatCost(range.length > 0 ? totals.cost / range.length : 0)} a day on average`}
            />
            <Kpi
              icon={Repeat}
              label="Requests"
              value={formatWhole(totals.requests)}
              detail={`${formatTokens(totals.tokens)} tokens in all`}
            />
            <Kpi
              icon={ArrowDownToLine}
              label="Input tokens"
              value={formatTokens(totals.input)}
              detail="sent to the models"
            />
            <Kpi
              icon={ArrowUpFromLine}
              label="Output tokens"
              value={formatTokens(totals.output)}
              detail="written by the models"
            />
            <Kpi
              icon={Database}
              label="Cache"
              value={formatTokens(totals.cacheRead + totals.cacheWrite)}
              detail={`${formatTokens(totals.cacheRead)} read · ${formatTokens(totals.cacheWrite)} written`}
            />
          </Reveal>

          <Reveal order={1}>
            <Plate title="Estimated cost per day" count={`${range.length} days`}>
              {totals.cost > 0 ? (
                <CostChart days={days} height={240} />
              ) : (
                <Empty
                  icon={CircleDollarSign}
                  title={filtered ? 'Nothing matches these filters' : 'No usage in this period'}
                  compact
                >
                  {data.collects
                    ? 'AVA reports its agents’ usage in shared projects every hour, numbers only.'
                    : 'Turn collection on in Settings to see what the agents cost.'}
                </Empty>
              )}
            </Plate>
          </Reveal>

          {rows.length > 0 && (
            <div className="grid gap-4 xl:grid-cols-3">
              <Reveal order={2} className="min-w-0">
                <Breakdown
                  title="By project"
                  groups={group(rows, (r) => r.project ?? '')}
                  current={filters.project}
                  onPick={(key) => set({ project: filters.project === key ? null : key })}
                  render={(key) => (
                    <>
                      <ProjectMark id={key} name={projectName(key)} size={20} />
                      <span className="truncate font-medium">{projectName(key)}</span>
                    </>
                  )}
                />
              </Reveal>
              <Reveal order={3} className="min-w-0">
                <Breakdown
                  title="By person"
                  groups={group(rows, (r) => r.login ?? '')}
                  current={filters.login}
                  onPick={(key) => set({ login: filters.login === key ? null : key })}
                  render={(key) => (
                    <>
                      <Avatar login={key} size={20} />
                      <span className="truncate font-medium">{key}</span>
                    </>
                  )}
                />
              </Reveal>
              <Reveal order={4} className="min-w-0">
                <Breakdown
                  title="By model"
                  groups={group(rows, (r) => r.model)}
                  current={filters.model}
                  onPick={(key) => set({ model: filters.model === key ? null : key })}
                  render={(key, rowsOf) => {
                    const kind = agentKind(rowsOf[0]?.agent);
                    return (
                      <>
                        {kind ? <ModelMark kind={kind} /> : <Cpu className="size-4 text-faint" />}
                        <span className="truncate font-mono text-xs">{key}</span>
                      </>
                    );
                  }}
                />
              </Reveal>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function ModelMark({ kind }: { kind: AgentKind }) {
  return (
    <span title={AGENT_NAMES[kind]} className="grid size-5 shrink-0 place-items-center">
      <ProviderIcon kind={kind} className="size-3.5" />
    </span>
  );
}

function CostsSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading the costs">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(176px,1fr))] gap-3">
        {Array.from({ length: 5 }, (_, i) => (
          <KpiSkeleton key={i} />
        ))}
      </div>
      <Plate title="Estimated cost per day">
        <div className="flex h-[240px] items-end gap-[3px] pl-12">
          {Array.from({ length: 30 }, (_, i) => (
            <Skeleton key={i} className="flex-1 rounded-b-none" style={{ height: `${25 + ((i * 41) % 65)}%` }} />
          ))}
        </div>
      </Plate>
    </div>
  );
}

type Totals = {
  cost: number;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
};

function sum(rows: UsageRow[]): Totals {
  const totals: Totals = { cost: 0, requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0 };
  for (const row of rows) {
    totals.cost += row.cost;
    totals.requests += row.requests;
    totals.input += row.input;
    totals.output += row.output;
    totals.cacheRead += row.cacheRead;
    totals.cacheWrite += row.cacheWrite;
  }
  totals.tokens = totals.input + totals.output + totals.cacheRead + totals.cacheWrite;
  return totals;
}

type Group = { key: string; rows: UsageRow[]; totals: Totals };

function group(rows: UsageRow[], keyOf: (row: UsageRow) => string): Group[] {
  const map = new Map<string, UsageRow[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  }
  return [...map.entries()]
    .map(([key, list]) => ({ key, rows: list, totals: sum(list) }))
    .sort((a, b) => b.totals.cost - a.totals.cost);
}

/** Where the cost went: a row per project, person or model, its share of the largest as a bar; a click filters by it. */
function Breakdown({
  title,
  groups,
  current,
  onPick,
  render,
}: {
  title: string;
  groups: Group[];
  current: string;
  onPick: (key: string) => void;
  render: (key: string, rows: UsageRow[]) => ReactNode;
}) {
  const top = groups[0]?.totals.cost ?? 0;
  const all = groups.reduce((s, g) => s + g.totals.cost, 0);
  return (
    <Plate title={title} count={groups.length} flush className="h-full">
      <div className="grid min-h-8 grid-cols-[minmax(0,1fr)_64px_80px] items-center gap-3 px-4">
        <ColumnHead>{title.replace('By ', '').replace(/^./, (c) => c.toUpperCase())}</ColumnHead>
        <ColumnHead className="text-right">Tokens</ColumnHead>
        <ColumnHead className="text-right">Cost</ColumnHead>
      </div>
      <ul className="flex flex-col pb-1.5">
        {groups.map((g) => {
          const picked = current === g.key;
          return (
            <li key={g.key}>
              <button
                type="button"
                onClick={() => onPick(g.key)}
                aria-pressed={picked}
                title={picked ? 'Show all again' : 'Filter by this'}
                className={`flex w-full flex-col gap-1.5 px-4 py-2 text-left transition-colors duration-[120ms] ${
                  picked ? 'bg-accent-soft' : 'hover:bg-hover'
                }`}
              >
                <span className="grid w-full grid-cols-[minmax(0,1fr)_64px_80px] items-center gap-3">
                  <span className="flex min-w-0 items-center gap-2">{render(g.key, g.rows)}</span>
                  <span className="num text-right text-xs text-muted">{formatTokens(g.totals.tokens)}</span>
                  <span className="num text-right font-medium">{formatCost(g.totals.cost)}</span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="flex-1">
                    <ShareBar share={top > 0 ? g.totals.cost / top : 0} />
                  </span>
                  <span className="num w-9 text-right text-[11px] text-faint">
                    {all > 0 ? `${Math.round((g.totals.cost / all) * 100)}%` : '—'}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Plate>
  );
}
