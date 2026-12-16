import { ArrowLineDownIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { type AgentKind, api, type CliUpdate } from '@/lib/api';
import { useInterval } from '@/lib/interval';

import { ProviderIcon } from '../ProviderIcon';
import { Button } from '../ui';
import { PanelHeader, Segment } from './Segment';

/** Newer releases of the installed agents; each update runs the CLI's own `update` in Terminal. */
export function UpdatesSegment() {
  const [updates, setUpdates] = useState<CliUpdate[]>([]);
  const [started, setStarted] = useState<ReadonlySet<AgentKind>>(new Set());

  const check = () => void api.cliUpdates().then(setUpdates, () => {});
  useInterval(check, 6 * 3_600_000);

  // Coming back from Terminal after an update: look again.
  useEffect(() => {
    if (started.size === 0) return;
    const onFocus = () => {
      check();
      setStarted(new Set());
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [started]);

  if (updates.length === 0) return null;
  const title = `${updates.length} CLI ${updates.length === 1 ? 'update' : 'updates'}`;

  function update(kinds: AgentKind[]) {
    for (const kind of kinds) void api.cliUpdate(kind);
    setStarted((s) => new Set([...s, ...kinds]));
  }

  return (
    <Segment
      label={title}
      align="right"
      width={360}
      button={
        <>
          <ArrowLineDownIcon className="size-3.5" />
          {title}
        </>
      }
    >
      {() => (
        <>
          <PanelHeader title={`${title} available`}>
            {updates.length > 1 && <Button onClick={() => update(updates.map((u) => u.kind))}>Update all</Button>}
          </PanelHeader>
          <ul className="flex flex-col p-1">
            {updates.map((u) => (
              <li key={u.kind} className="flex items-center gap-2.5 rounded-md px-2 py-1.5">
                <ProviderIcon kind={u.kind} className="size-4" />
                <span className="flex-1">{u.name}</span>
                <span className="text-xs text-muted tabular-nums">
                  {u.current} → <span className="text-foreground">{u.latest}</span>
                </span>
                {started.has(u.kind) ? (
                  <span className="w-[68px] text-right text-xs text-muted">In Terminal</span>
                ) : (
                  <Button className="w-[68px] justify-center" onClick={() => update([u.kind])}>
                    Update
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Segment>
  );
}
