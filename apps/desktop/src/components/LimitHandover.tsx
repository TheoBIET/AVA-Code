import { CaretDownIcon, GaugeIcon } from '@getnothing/icons';
import { type MouseEvent, useState } from 'react';

import type { LimitFallback } from '@/lib/api';
import { type LimitHit, fallbackHint, fallbacksOf, handOver, limitLabel } from '@/lib/limits';
import { notify } from '@/lib/notify';

import { type MenuItem, useOverlay } from './Overlay';
import { ProviderIcon } from './ProviderIcon';
import { Button } from './ui';

/** The menu items that hand a limit's work over, one per account to go on with. */
export function continueItems(
  fallbacks: LimitFallback[],
  onPick: (to: LimitFallback) => void,
  loading = false,
): MenuItem[] {
  if (fallbacks.length === 0)
    return [
      {
        label: loading ? 'Looking for another account…' : 'No other account or agent is free',
        disabled: true,
      },
    ];
  return fallbacks.map((f) => ({
    label: `Continue on ${f.label}`,
    hint: fallbackHint(f),
    mark: <ProviderIcon kind={f.agent} />,
    onSelect: () => onPick(f),
  }));
}

/** Hands the work over and says so; `onOpen` brings the session up where the new tab opens. */
export async function continueOn(
  hit: LimitHit,
  to: LimitFallback,
  projectId: string,
  taskId: string | null,
  onOpen?: () => void | Promise<void>,
) {
  try {
    await onOpen?.();
    await handOver(hit, to, projectId, taskId);
    notify.success(`Handed over to ${to.label}`, 'Same folder, new tab: told the task and what was done.');
  } catch (e) {
    notify.error('Couldn’t hand the work over', e);
  }
}

/** "Continue on…": the accounts and agents to go on with, in a menu under the button. */
export function ContinueOnButton({
  hit,
  projectId,
  taskId = null,
  onOpen,
  variant = 'secondary',
  label = 'Continue on…',
  className = '',
}: {
  hit: LimitHit;
  projectId: string;
  taskId?: string | null;
  onOpen?: () => void | Promise<void>;
  variant?: 'primary' | 'secondary' | 'ghost';
  label?: string;
  className?: string;
}) {
  const { openMenuAt } = useOverlay();
  const [busy, setBusy] = useState(false);
  async function open(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    setBusy(true);
    const list = await fallbacksOf(hit).catch(() => []);
    setBusy(false);
    openMenuAt(
      box.left,
      box.bottom + 4,
      continueItems(list, (to) => void continueOn(hit, to, projectId, taskId, onOpen)),
    );
  }
  return (
    <Button variant={variant} className={className} disabled={busy} onClick={(e) => void open(e)}>
      {label}
      <CaretDownIcon className="size-3.5 opacity-70" />
    </Button>
  );
}

/** Over an agent's terminal stopped by a limit: what happened, and the way on. */
export function LimitBanner({ hit, projectId }: { hit: LimitHit; projectId: string }) {
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b border-border bg-raised px-3 py-1.5 text-xs text-muted"
    >
      <GaugeIcon className="size-3.5 shrink-0 text-warning" />
      <span className="min-w-0 flex-1 truncate" title={hit.message}>
        <span className="text-foreground">{limitLabel(hit)}</span>
        {' · '}
        Hand the work over, or wait and prompt it again.
      </span>
      <ContinueOnButton hit={hit} projectId={projectId} />
    </div>
  );
}
