import { Folder } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';

import { type Agent, type HermesUsage, type Project, type UsageGroup, type UsageReport, api } from '@/lib/api';
import { projectForFolder } from '@/lib/folders';
import { baseName, formatCost, formatCount, formatWhole } from '@/lib/format';
import { MACHINE } from '@/lib/platform';
import { useUsage } from '@/lib/useAgents';

import { ProjectLogo } from './ProjectLogo';
import { ProviderIcon } from './ProviderIcon';
import { CumulativeArea, UsageChart } from './UsageChart';

const RANGES = [7, 30, 90];
const PROVIDERS: { kind: 'claude' | 'codex'; name: string; color: string }[] = [
  { kind: 'claude', name: 'Claude Code', color: 'bg-series-claude' },
  { kind: 'codex', name: 'Codex', color: 'bg-series-codex' },
];
const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

/** What the agents did on this Mac and what it would cost on the API: a headline, a timeline, then where it went. */
export function UsageStats({ agents, projects }: { agents: Agent[]; projects: Project[] }) {
  const [days, setDays] = useState(30);
  const { report, loading, error } = useUsage(days);

  return (
    <section className="flex flex-col gap-5">
      <div className="flex items-end gap-4">
        <div className="flex flex-1 flex-col gap-1">
          <h2 className="text-lg font-semibold tracking-[-0.01em]">Usage</h2>
          <p className="max-w-[65ch] text-muted">
            Claude Code and Codex, read from their logs on this {MACHINE} and priced at API list rates: what the same
            work would cost on the API, not what a subscription bills. Hermes, below, counts apart.
          </p>
        </div>
        <div role="radiogroup" aria-label="Range" className="flex gap-0.5 rounded-md bg-window p-0.5">
          {RANGES.map((range) => (
            <button
              key={range}
              type="button"
              role="radio"
              aria-checked={days === range}
              onClick={() => setDays(range)}
              className={`h-6 rounded px-2 text-xs transition-colors duration-100 ${days === range ? 'bg-panel text-foreground shadow-[0_0_0_1px_var(--color-border)]' : 'text-muted hover:text-foreground'}`}
            >
              {range} days
            </button>
          ))}
        </div>
      </div>

      {error && <p className="text-danger">{error}</p>}
      {!report && !error && <UsageSkeleton />}
      {report && (
        <div className={`flex flex-col gap-4 transition-opacity ${loading ? 'opacity-60' : ''}`}>
          <Headline report={report} days={days} />
          <Card>
            <UsageChart days={report.days} />
          </Card>
          <div className="grid grid-cols-2 gap-4">
            <ProjectsCard groups={report.byFolder} projects={projects} />
            <ModelsCard groups={report.byModel} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <TokensCard totals={report.totals} />
            <AccountsCard groups={report.byAccount} agents={agents} />
          </div>
          <HermesUsageCard days={days} />
          {report.unpricedModels.length > 0 && (
            <p className="text-xs text-muted">
              No price known for {report.unpricedModels.join(', ')}: their tokens count, their cost does not.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** The page's shape while the logs are read: the headline, the chart's bars, the four cards. */
function UsageSkeleton() {
  const bars = [38, 52, 30, 66, 48, 72, 40, 58, 80, 46, 62, 34, 70, 54, 88, 44, 60, 36, 74, 50, 64, 42, 78, 56];
  const block = 'skeleton rounded';
  return (
    <div className="flex flex-col gap-4" aria-label="Reading the agents’ logs" aria-busy="true">
      <div className="grid grid-cols-[1fr_minmax(0,320px)] gap-10 rounded-lg border border-border p-5">
        <div className="flex flex-col gap-3">
          <div className={`h-3 w-40 ${block}`} />
          <div className={`h-10 w-48 ${block}`} />
          <div className={`h-3 w-64 ${block}`} />
        </div>
        <div className="flex flex-col justify-center gap-3">
          <div className={`h-12 ${block}`} />
          <div className={`h-2 rounded-full ${block}`} />
          <div className={`h-3 w-3/4 ${block}`} />
        </div>
      </div>
      <div className="flex flex-col gap-4 rounded-lg border border-border p-5">
        <div className={`h-3 w-56 ${block}`} />
        <div className="flex h-44 items-end gap-[3px] pl-14">
          {bars.map((h, i) => (
            <div
              key={i}
              className="skeleton flex-1 rounded-t-[4px]"
              style={{ height: `${h}%`, animationDelay: `${i * 40}ms` }}
            />
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4">
        {[0, 1].map((i) => (
          <div key={i} className="flex flex-col gap-3 rounded-lg border border-border p-5">
            <div className={`h-3 w-24 ${block}`} />
            {[0, 1, 2].map((j) => (
              <div key={j} className={`h-2 ${block}`} style={{ width: `${90 - j * 20}%` }} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Hermes's own spend: the API calls its sessions made (on Discord, from cron jobs, its CLI), billed by its provider
 * apart from the coding agents. Shown when a Hermes install has sessions in the range.
 */
function HermesUsageCard({ days }: { days: number }) {
  const [usage, setUsage] = useState<HermesUsage | null>(null);
  useEffect(() => {
    void api.hermesUsage(days).then(setUsage, () => setUsage(null));
  }, [days]);
  if (!usage || usage.sessions === 0) return null;
  const top = usage.byModel[0]?.[2] ?? 0;
  return (
    <Card title="Hermes" aside={<span className="text-xs text-muted">its own API spend, apart from the above</span>}>
      <div className="grid grid-cols-4 gap-4">
        <Figure label="Cost" value={formatCost(usage.cost)} />
        <Figure label="Sessions" value={formatWhole(usage.sessions)} />
        <Figure label="Input" value={formatCount(usage.input)} />
        <Figure label="Output" value={formatCount(usage.output)} />
      </div>
      <div className="mt-4 grid grid-cols-2 gap-6">
        <ul className="flex flex-col gap-2" aria-label="Hermes models">
          {usage.byModel.map(([model, sessions, cost]) => (
            <li key={model} className="flex flex-col gap-1 text-[13px]">
              <div className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{model}</span>
                <span className="text-xs text-muted">{formatWhole(sessions)} sessions</span>
                <span className="tabular-nums">{formatCost(cost)}</span>
              </div>
              <div className="h-1 overflow-hidden rounded-full bg-hover">
                <div
                  className="h-full rounded-full bg-accent"
                  style={{ width: `${top > 0 ? (cost / top) * 100 : 0}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
        <ul className="flex flex-col gap-1.5 text-[13px]" aria-label="Where Hermes sessions came from">
          {usage.bySource.map(([source, sessions]) => (
            <li key={source} className="flex justify-between">
              <span className="capitalize">{source}</span>
              <span className="text-muted tabular-nums">{formatWhole(sessions)}</span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

function Card({ title, aside, children }: { title?: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-lg border border-border p-5">
      {title && (
        <header className="flex items-baseline gap-2">
          <h3 className="flex-1 font-medium">{title}</h3>
          {aside && <span className="text-xs text-muted">{aside}</span>}
        </header>
      )}
      {children}
    </section>
  );
}

/** The cost in large, how it splits between the agents, and the counts behind it. */
function Headline({ report, days }: { report: UsageReport; days: number }) {
  const { totals } = report;
  const perProvider = PROVIDERS.map((p) => ({
    ...p,
    cost: report.days.reduce((sum, d) => sum + d[p.kind], 0),
  }));
  const total = perProvider.reduce((sum, p) => sum + p.cost, 0);
  const busiest = report.days.reduce<UsageReport['days'][number] | null>(
    (best, d) => (best === null || d.claude + d.codex > best.claude + best.codex ? d : best),
    null,
  );
  const tokens = totals.input + totals.output + totals.cacheRead + totals.cacheWrite;

  return (
    <section className="overflow-hidden rounded-lg border border-border">
      <div className="grid grid-cols-[1fr_minmax(0,320px)] gap-10 p-5">
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted">Estimated cost, last {days} days</span>
          <span className="text-[40px] leading-none font-semibold tracking-[-0.03em] tabular-nums">
            {formatCost(totals.cost)}
          </span>
          <span className="mt-2 text-muted">
            {formatCost(totals.cost / days)} a day on average
            {busiest && busiest.claude + busiest.codex > 0 && (
              <>
                {' · '}busiest {day.format(new Date(`${busiest.date}T12:00:00`))},{' '}
                {formatCost(busiest.claude + busiest.codex)}
              </>
            )}
          </span>
        </div>

        <div className="flex flex-col justify-center gap-3">
          <CumulativeArea days={report.days} />
          <div className="flex h-2 gap-[2px] overflow-hidden rounded-full bg-active" aria-hidden="true">
            {perProvider.map(
              (p) => p.cost > 0 && <span key={p.kind} className={p.color} style={{ flexGrow: p.cost }} />,
            )}
          </div>
          {perProvider.map((p) => (
            <div key={p.kind} className="flex items-center gap-2">
              <ProviderIcon kind={p.kind} />
              <span>{p.name}</span>
              <span className="ml-auto tabular-nums">{formatCost(p.cost)}</span>
              <span className="w-10 text-right text-xs text-muted tabular-nums">
                {total > 0 ? Math.round((p.cost / total) * 100) : 0}%
              </span>
            </div>
          ))}
        </div>
      </div>

      <dl className="grid grid-cols-4 divide-x divide-border border-t border-border bg-window/40">
        <Figure label="Tokens" value={formatCount(tokens)} />
        <Figure label="Requests" value={formatWhole(totals.requests)} />
        <Figure label="Sessions" value={formatWhole(report.sessions)} />
        <Figure label="Per session" value={report.sessions > 0 ? formatCost(totals.cost / report.sessions) : '–'} />
      </dl>
    </section>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 px-5 py-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}

/** A row of a ranking: a mark, a name, a share bar and the cost. */
function Ranked({
  mark,
  name,
  detail,
  cost,
  share,
  bar = 'bg-muted',
}: {
  mark: ReactNode;
  name: string;
  detail?: string;
  cost: number;
  share: number;
  bar?: string;
}) {
  return (
    <li className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        {mark}
        <span className="truncate" title={detail}>
          {name}
        </span>
        <span className="ml-auto shrink-0 tabular-nums">{formatCost(cost)}</span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-active" aria-hidden="true">
        <div className={`h-full rounded-full ${bar}`} style={{ width: `${Math.max(share * 100, 1)}%` }} />
      </div>
    </li>
  );
}

/** Folders added up per project when they belong to one; the rest by folder. */
function ProjectsCard({ groups, projects }: { groups: UsageGroup[]; projects: Project[] }) {
  const rows = useMemo(() => {
    const byKey = new Map<string, { project: Project | null; name: string; folders: string[]; cost: number }>();
    for (const g of groups) {
      const project = g.key ? projectForFolder(g.key, projects) : null;
      const key = project ? `project:${project.id}` : `folder:${g.key}`;
      const row = byKey.get(key) ?? {
        project,
        name: project?.name ?? (baseName(g.key) || 'Unknown folder'),
        folders: [],
        cost: 0,
      };
      row.folders.push(g.key);
      row.cost += g.cost;
      byKey.set(key, row);
    }
    return [...byKey.values()].sort((a, b) => b.cost - a.cost);
  }, [groups, projects]);
  const top = rows[0]?.cost || 1;
  const shown = rows.slice(0, 7);

  return (
    <Card title="Projects" aside={rows.length > shown.length ? `${rows.length - shown.length} more` : undefined}>
      {rows.length === 0 ? (
        <p className="text-muted">No sessions in this range.</p>
      ) : (
        <ul className="flex flex-col gap-3.5">
          {shown.map((r) => (
            <Ranked
              key={r.project?.id ?? r.folders[0]}
              mark={
                r.project ? (
                  <ProjectLogo project={r.project} className="size-4 text-[9px]" />
                ) : (
                  <Folder className="size-4 shrink-0 text-faint" />
                )
              }
              name={r.name}
              detail={r.folders.join('\n')}
              cost={r.cost}
              share={r.cost / top}
              bar={r.project ? 'bg-accent' : 'bg-muted'}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}

function ModelsCard({ groups }: { groups: UsageGroup[] }) {
  const top = groups[0]?.cost || 1;
  return (
    <Card title="Models">
      <ul className="flex flex-col gap-3.5">
        {groups.slice(0, 7).map((g) => (
          <Ranked
            key={`${g.kind}-${g.key}`}
            mark={g.kind ? <ProviderIcon kind={g.kind} /> : null}
            name={g.key}
            cost={g.cost}
            share={g.cost / top}
            bar={g.kind === 'codex' ? 'bg-series-codex' : 'bg-series-claude'}
          />
        ))}
      </ul>
    </Card>
  );
}

/** Where the tokens went: most are cache reads, which is why the bill stays lower than the count suggests. */
function TokensCard({ totals }: { totals: UsageGroup }) {
  const parts = [
    { label: 'Cache reads', value: totals.cacheRead, shade: 'bg-foreground/80' },
    { label: 'Cache writes', value: totals.cacheWrite, shade: 'bg-foreground/50' },
    { label: 'Input', value: totals.input, shade: 'bg-foreground/30' },
    { label: 'Output', value: totals.output, shade: 'bg-foreground/15' },
  ];
  const total = parts.reduce((sum, p) => sum + p.value, 0) || 1;
  return (
    <Card title="Tokens" aside={formatCount(total)}>
      <div className="flex h-2 gap-[2px] overflow-hidden rounded-full" aria-hidden="true">
        {parts.map((p) => p.value > 0 && <span key={p.label} className={p.shade} style={{ flexGrow: p.value }} />)}
      </div>
      <dl className="flex flex-col gap-2">
        {parts.map((p) => (
          <div key={p.label} className="flex items-center gap-2">
            <span className={`size-2 rounded-[2px] ${p.shade}`} />
            <dt className="text-muted">{p.label}</dt>
            <dd className="ml-auto tabular-nums">{formatCount(p.value)}</dd>
            <dd className="w-9 text-right text-xs text-muted tabular-nums">{Math.round((p.value / total) * 100)}%</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function AccountsCard({ groups, agents }: { groups: UsageGroup[]; agents: Agent[] }) {
  const labels = new Map(agents.flatMap((agent) => agent.accounts.map((a) => [a.id, a] as const)));
  const top = groups[0]?.cost || 1;
  return (
    <Card title="Accounts">
      <ul className="flex flex-col gap-3.5">
        {groups.map((g) => {
          const account = labels.get(g.key);
          return (
            <Ranked
              key={g.key}
              mark={g.kind ? <ProviderIcon kind={g.kind} /> : null}
              name={account ? `${account.label}${account.email ? ` · ${account.email}` : ''}` : g.key}
              cost={g.cost}
              share={g.cost / top}
              bar={g.kind === 'codex' ? 'bg-series-codex' : 'bg-series-claude'}
            />
          );
        })}
      </ul>
    </Card>
  );
}
