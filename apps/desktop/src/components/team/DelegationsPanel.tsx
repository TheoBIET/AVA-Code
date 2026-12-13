import { ArrowsSplitIcon, CaretRightIcon, WarningIcon } from '@getnothing/icons';
import { type ReactNode, useState } from 'react';

import { api, type Delegation, type DelegationStats, type Project } from '@/lib/api';
import { childLabel, DELEGATION_WORDS, isLive, useDelegations } from '@/lib/delegations';
import { formatDuration } from '@/lib/format';
import { optimistic } from '@/lib/optimistic';
import { timeAgo } from '@/lib/time';

import { AgentMark, type AgentState } from '../AgentMark';
import { useOverlay } from '../Overlay';
import { PLATE, PLATE_ROWS, ROW, SectionHead } from '../Plates';
import { Button } from '../ui';

/** The mark's state for each status of a delegation. */
const MARK_STATE: Record<Delegation['status'], AgentState> = {
  queued: 'idle',
  running: 'working',
  verifying: 'working',
  reviewing: 'working',
  passed: 'done',
  failed: 'stopped',
  needsYou: 'waiting',
  cancelled: 'idle',
};

/** A review's verdict in words, and its colour; `pending` while it runs. */
const VERDICTS: Record<'approve' | 'changes' | 'unclear' | 'pending', { word: string; tone: string }> = {
  approve: { word: 'Approves', tone: 'text-success' },
  changes: { word: 'Asks for changes', tone: 'text-warning' },
  unclear: { word: 'No clear verdict', tone: 'text-muted' },
  pending: { word: 'Reading the diff…', tone: 'text-muted' },
};

/** A delegation's numbers in a line, for the team's list. */
export function delegationLine(stats: DelegationStats | null | undefined): string {
  if (!stats || stats.total === 0) return 'None yet';
  const parts = [stats.live ? `${stats.live} working` : '', stats.needsYou ? `${stats.needsYou} need you` : ''];
  if (stats.doneRate !== null) parts.push(`${Math.round(stats.doneRate * 100)}% passed`);
  return parts.filter(Boolean).join(' · ') || `${stats.total} done`;
}

/** The team's entry for delegations, above its members. */
export function DelegationsEntry({
  project,
  selected,
  onSelect,
}: {
  project: Project;
  selected: boolean;
  onSelect: () => void;
}) {
  const data = useDelegations(project.id);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`flex w-full items-center gap-3 border-b border-border py-2 pr-4 pl-4 text-left transition-colors duration-100 ${
        selected ? 'bg-active' : 'hover:bg-hover'
      }`}
    >
      <span className="grid size-7 shrink-0 place-items-center bg-hover squircle text-muted">
        <ArrowsSplitIcon className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">Delegations</span>
        <span className="truncate text-xs text-muted">{delegationLine(data?.stats)}</span>
      </span>
    </button>
  );
}

/**
 * A project's delegations (delegations.rs): what its agents handed to child agents, each with a brief AVA checked,
 * the review by the other model family, and the numbers.
 */
export function DelegationsPanel({ project }: { project: Project }) {
  const data = useDelegations(project.id);
  const [open, setOpen] = useState<string | null>(null);
  const list = data?.delegations ?? [];
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8 px-8 py-8">
      <header>
        <h1 className="text-xl font-semibold tracking-[-0.015em]">Delegations</h1>
        <p className="mt-1 max-w-[62ch] text-muted">
          Work an agent handed to a child agent with <code className="font-mono text-xs">delegate_task</code>, in a
          worktree of its own. Each carries a brief: what it owns, what it must not touch, the command that says it is
          done. AVA checks it when the child stops, then has the other model family review the diff.
        </p>
      </header>

      <Numbers stats={data?.stats ?? null} />

      <section>
        <SectionHead title="All delegations" count={list.length} />
        {list.length === 0 ? (
          <p className="text-muted">
            None yet. Ask your agent in Home’s chat, or one in a session, to delegate a bounded piece of work.
          </p>
        ) : (
          <div className={PLATE_ROWS}>
            {list.map((d) => (
              <Row
                key={d.id}
                delegation={d}
                open={open === d.id}
                onToggle={() => setOpen(open === d.id ? null : d.id)}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/** Delegations, done rate and median time, on one plate. */
function Numbers({ stats }: { stats: DelegationStats | null }) {
  const figures: { label: string; value: string; detail: string }[] = [
    {
      label: 'Delegations',
      value: stats ? String(stats.total) : '–',
      detail: stats?.live ? `${stats.live} working now` : 'none working',
    },
    {
      label: 'Done rate',
      value: stats?.doneRate != null ? `${Math.round(stats.doneRate * 100)}%` : '–',
      detail: stats ? `${stats.passed} passed, ${stats.failed} failed` : '',
    },
    {
      label: 'Median run',
      value: stats?.medianSeconds != null ? formatDuration(stats.medianSeconds) : '–',
      detail: 'start to verdict',
    },
  ];
  return (
    <div className={`${PLATE} grid grid-cols-3 divide-x divide-border`}>
      {figures.map((f) => (
        <div key={f.label} className="flex flex-col gap-0.5 px-4 py-3.5">
          <span className="text-xs text-muted">{f.label}</span>
          <span className="num text-title font-semibold">{f.value}</span>
          <span className="truncate text-xs text-faint">{f.detail}</span>
        </div>
      ))}
    </div>
  );
}

function Row({ delegation: d, open, onToggle }: { delegation: Delegation; open: boolean; onToggle: () => void }) {
  const said = DELEGATION_WORDS[d.status];
  return (
    <div className="flex flex-col">
      <button type="button" onClick={onToggle} aria-expanded={open} className={`${ROW} hover:bg-hover`}>
        <AgentMark kind={d.agent} state={MARK_STATE[d.status]} size={24} title={childLabel(d)} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{d.title}</span>
          <span className="truncate text-xs text-muted">
            {childLabel(d)} for {d.leadName}
            {d.branch && (
              <>
                {' · '}
                <span className="font-mono">{d.branch}</span>
              </>
            )}
            {' · '}
            {timeAgo(new Date(d.createdAt).toISOString())}
          </span>
        </span>
        {d.overlaps.length > 0 && isLive(d.status) && (
          <WarningIcon title="Overlaps another child" className="size-3.5 shrink-0 text-warning" />
        )}
        <span className={`shrink-0 text-xs font-medium ${said.tone}`}>{said.word}</span>
        <CaretRightIcon className={`size-3.5 shrink-0 text-faint transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && <Detail delegation={d} />}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] gap-3">
      <span className="text-xs leading-5 text-muted">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Paths({ paths, tone = '' }: { paths: string[]; tone?: string }) {
  if (!paths.length) return <span className="text-faint">Nothing</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {paths.map((p) => (
        <code key={p} className={`rounded-chip bg-hover px-1.5 py-0.5 font-mono text-xs ${tone}`}>
          {p}
        </code>
      ))}
    </div>
  );
}

function Detail({ delegation: d }: { delegation: Delegation }) {
  const { confirm } = useOverlay();
  const review = d.reviews.at(-1) ?? null;
  const check = d.check;
  const returnsTo = d.brief.returnsTo.startsWith('member:') ? 'a member' : d.brief.returnsTo;
  async function stop() {
    const ok = await confirm({
      title: `Stop “${d.title}”?`,
      body: 'Its run ends and its review is cancelled, with the delegations its child started. Its worktree stays.',
      confirmLabel: 'Stop',
      danger: true,
    });
    if (ok) await optimistic({ call: () => api.cancelDelegation(d.id), error: 'Couldn’t stop the delegation' });
  }
  return (
    <div className="flex flex-col gap-3 bg-plate-2 px-4 py-4 text-[13px]">
      {d.reason && (
        <p className={d.status === 'failed' || d.status === 'needsYou' ? 'text-warning' : 'text-muted'}>{d.reason}</p>
      )}
      {d.overlaps.map((o) => (
        <p key={o.delegationId} className="flex items-start gap-1.5 text-warning">
          <WarningIcon className="mt-0.5 size-3.5 shrink-0" />
          <span>
            Its OWNS overlaps “{o.title}”: <span className="font-mono text-xs">{o.pairs.join(', ')}</span>
          </span>
        </p>
      ))}
      <Field label="Owns">
        <Paths paths={d.brief.owns} />
      </Field>
      <Field label="Must not touch">
        <Paths paths={d.brief.mustNotTouch} />
      </Field>
      <Field label="Done means">
        <code className="font-mono text-xs">{d.brief.doneMeans}</code>
      </Field>
      <Field label="Returns to">
        <span className="capitalize">{returnsTo}</span>
      </Field>
      {check && (
        <Field label="AVA’s check">
          <div className="flex flex-col gap-1.5">
            <span>
              {check.changed.length} {check.changed.length === 1 ? 'file' : 'files'} changed
              {check.outside.length === 0 && check.forbidden.length === 0 ? ', all inside Owns' : ''}
              {' · '}
              {check.code === 0 ? (
                <span className="text-success">Done means passed in {check.seconds} s</span>
              ) : (
                <span className="text-danger">
                  Done means {check.code === null ? 'did not finish' : `exited ${check.code}`}
                </span>
              )}
            </span>
            {check.outside.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-xs text-danger">Outside Owns</span>
                <Paths paths={check.outside} tone="text-danger" />
              </div>
            )}
            {check.forbidden.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-xs text-danger">In Must not touch</span>
                <Paths paths={check.forbidden} tone="text-danger" />
              </div>
            )}
            {check.code !== 0 && check.tail.trim() && (
              <pre className="max-h-48 overflow-auto rounded-control bg-hover px-3 py-2 font-mono text-xs leading-5 whitespace-pre">
                {check.tail}
              </pre>
            )}
          </div>
        </Field>
      )}
      {review && (
        <Field label={`Review by ${review.agent === 'codex' ? 'Codex' : 'Claude Code'}`}>
          <div className="flex flex-col gap-1.5">
            <span className={VERDICTS[review.verdict ?? 'pending'].tone}>
              {VERDICTS[review.verdict ?? 'pending'].word}
              {review.round > 1 ? ` · round ${review.round}` : ''}
            </span>
            {review.summary && (
              <p className="whitespace-pre-wrap text-muted">{review.summary.replace(/\n*VERDICT:.*$/i, '').trim()}</p>
            )}
          </div>
        </Field>
      )}
      {d.result && (
        <Field label="Its last word">
          <p className="whitespace-pre-wrap text-muted">{d.result}</p>
        </Field>
      )}
      {isLive(d.status) && (
        <div className="flex gap-2 pt-1">
          {d.status === 'needsYou' && (
            <Button
              variant="primary"
              onClick={() =>
                void optimistic({ call: () => api.approveDelegation(d.id), error: 'Couldn’t let it go on' })
              }
            >
              Let it go on
            </Button>
          )}
          {d.mode === 'interactive' && d.status === 'running' && (
            <Button
              onClick={() => void optimistic({ call: () => api.verifyDelegation(d.id), error: 'Couldn’t check it' })}
            >
              Check its brief now
            </Button>
          )}
          <Button variant="ghost" onClick={() => void stop()}>
            Stop…
          </Button>
        </div>
      )}
    </div>
  );
}
