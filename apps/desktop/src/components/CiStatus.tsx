import {
  ArrowClockwiseIcon,
  ArrowSquareOutIcon,
  CheckCircleIcon,
  CircleDashedIcon,
  GitMergeIcon,
  MinusCircleIcon,
  WrenchIcon,
  XCircleIcon,
} from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { type CheckState, type PullCi, type Run, api } from '@/lib/api';
import {
  CHECK_DOTS,
  CHECK_TONES,
  CHECK_WORDS,
  checkName,
  checksSummary,
  INFRA_WORDS,
  pullInfra,
  pullTitle,
  refreshCi,
  sortChecks,
} from '@/lib/ci';
import { openExternal } from '@/lib/externalLinks';
import type { IconComponent } from '@/lib/icons';
import { notify } from '@/lib/notify';
import { pullNoun } from '@/lib/pulls';

import { hasAgentIn, sendToAgentIn } from './TerminalPane';
import { Button, IconButton } from './ui';

/**
 * The CI loop's pieces (`ci.rs`, `lib/ci.ts`): the dot a card and a session show, the checks listed in the task, and
 * Fix it, which sends the failing step's log to the agent.
 */

/** A pull request's checks as a small dot; its words in the tooltip and for screen readers. */
export function CiDot({ pull, className = '' }: { pull: PullCi; className?: string }) {
  if (pull.state === 'none' || pull.pullState !== 'open') return null;
  return (
    <span
      role="img"
      aria-label={CHECK_WORDS[pull.state]}
      title={pullTitle(pull)}
      className={`inline-block size-1.5 shrink-0 rounded-full ${CHECK_DOTS[pull.state]} ${className}`}
    />
  );
}

const CHECK_ICONS: Record<CheckState, IconComponent> = {
  none: CircleDashedIcon,
  pending: CircleDashedIcon,
  passing: CheckCircleIcon,
  failing: XCircleIcon,
  skipped: MinusCircleIcon,
};

/**
 * Fix it: the failing step's log to the agent. Into its terminal when one is open on the pull request's branch,
 * pasted at its prompt; else a headless run on that branch (its session, made when missing). Says what it did.
 */
export async function fixCi(url: string): Promise<'session' | Run | null> {
  try {
    const plan = await api.ciFixPlan(url);
    if (plan.folder && hasAgentIn(plan.folder) && sendToAgentIn(plan.folder, plan.prompt)) {
      await api.ciFixSent(plan.url, plan.sha).catch(() => {});
      notify.success('Sent to the agent', 'The failing log is at its prompt, in its session.');
      return 'session';
    }
    const run = await api.ciFixRun(plan.url, plan.prompt);
    notify.success('An agent is on it', `${run.title}: a headless run on the ${pullNoun(plan.url)}’s branch.`);
    return run;
  } catch (e) {
    notify.error('Couldn’t send the failure to an agent', e);
    return null;
  }
}

/**
 * The checks of a task's pull request, in its modal: their state in a line, each check with its link, Fix it when
 * they fail, and a word when they pass on work waiting to be merged. Looked at again when it opens.
 */
export function CiChecks({ pull, ready }: { pull: PullCi; ready: boolean }) {
  const [fixing, setFixing] = useState(false);
  useEffect(() => {
    if (pull.pullState === 'open') refreshCi(pull.url);
  }, [pull.url, pull.pullState]);
  const checks = sortChecks(pull.checks);
  const failing = pull.state === 'failing' && pull.pullState === 'open';
  const infra = pullInfra(pull);
  const Icon = CHECK_ICONS[pull.state];
  return (
    <section aria-label="Checks" className="flex flex-col gap-1.5 px-2 py-1.5">
      <div className="flex items-center gap-1.5">
        <span className="text-xs text-faint">Checks</span>
        <IconButton
          label="Look at the checks again"
          size="sm"
          className="ml-auto size-5! text-faint"
          onClick={() => refreshCi(pull.url)}
        >
          <ArrowClockwiseIcon className="size-3!" />
        </IconButton>
      </div>
      <div className={`flex items-center gap-1.5 text-[13px] ${CHECK_TONES[pull.state]}`}>
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span className="font-medium">{pull.pullState === 'open' ? CHECK_WORDS[pull.state] : pullTitle(pull)}</span>
      </div>
      <span className="text-xs text-muted">{checksSummary(pull.checks)}</span>
      {ready && (
        <span className="flex items-center gap-1.5 rounded-chip bg-success/10 px-1.5 py-1 text-xs text-success">
          <GitMergeIcon className="size-3.5 shrink-0" aria-hidden />
          Ready to merge
        </span>
      )}
      {failing && infra && (
        <span className="rounded-chip bg-hover px-1.5 py-1 text-xs text-muted">
          {INFRA_WORDS[infra]}: not the code’s fault, nothing for an agent to fix.
        </span>
      )}
      {failing && !infra && (
        <Button
          className="mt-0.5 h-7 justify-center text-xs"
          disabled={fixing}
          title="Send the failing step’s log to the agent: its terminal when open, else a headless run on the branch"
          onClick={async () => {
            setFixing(true);
            await fixCi(pull.url);
            setFixing(false);
          }}
        >
          <WrenchIcon /> {fixing ? 'Reading the log…' : 'Fix it'}
        </Button>
      )}
      {checks.length > 0 && (
        <ul className="-mx-1 flex flex-col">
          {checks.map((check) => {
            const CheckIcon = CHECK_ICONS[check.state];
            const name = checkName(check);
            return (
              <li key={`${check.workflow ?? ''}/${check.name}`} className="flex h-6 min-w-0 items-center gap-1.5 px-1">
                <CheckIcon title={CHECK_WORDS[check.state]} className={`size-3 shrink-0 ${CHECK_TONES[check.state]}`} />
                <span className="min-w-0 flex-1 truncate text-xs" title={name}>
                  {name}
                </span>
                {check.url && (
                  <IconButton
                    label={`Open ${name}`}
                    size="sm"
                    className="size-5! shrink-0 text-faint"
                    onClick={() => openExternal(check.url ?? '')}
                  >
                    <ArrowSquareOutIcon className="size-3!" />
                  </IconButton>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
