import { CoffeeIcon } from '@getnothing/icons';
import { useState } from 'react';

import { api, type KeepAwakeMode, type KeepAwakeStatus } from '@/lib/api';
import { useInterval } from '@/lib/interval';
import { MACHINE } from '@/lib/platform';

import { PanelHeader, Segment } from './Segment';

export const MODES: { mode: KeepAwakeMode; label: string; detail: string }[] = [
  { mode: 'on', label: 'On', detail: `Keep this ${MACHINE} awake while AVA Code is open` },
  { mode: 'agent', label: 'While an agent works', detail: 'Stay awake while Claude Code or Codex runs' },
  { mode: 'off', label: 'Off', detail: `Let the ${MACHINE} sleep as usual` },
];

/** Keeps the Mac from sleeping, always or while an agent runs. */
export function KeepAwakeSegment() {
  const [status, setStatus] = useState<KeepAwakeStatus | null>(null);
  // In "agent" mode the backend starts and stops keeping awake by itself.
  useInterval(() => void api.keepAwakeStatus().then(setStatus, () => {}), 15_000);

  if (!status) return null;
  const current = MODES.find((m) => m.mode === status.mode);
  const buttonLabel = { on: 'Awake', agent: 'Agent', off: null }[status.mode];

  return (
    <Segment
      label={`Keep this ${MACHINE} awake`}
      align="right"
      width={320}
      button={
        <>
          <CoffeeIcon className={`size-3.5 ${status.active ? 'text-foreground' : ''}`} />
          {buttonLabel}
          {status.active && <span className="size-1.5 rounded-full bg-success" aria-label="Keeping awake now" />}
        </>
      }
    >
      {() => (
        <>
          <PanelHeader title="Keep awake">
            <span className="text-xs text-muted">
              {current?.label}
              {status.mode !== 'off' && (status.active ? ' · active' : ' · idle')}
            </span>
          </PanelHeader>
          <div role="radiogroup" aria-label="Keep awake" className="flex flex-col p-1">
            {MODES.map(({ mode, label, detail }) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={status.mode === mode}
                onClick={() => void api.setKeepAwake(mode).then(setStatus, () => {})}
                className="flex items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-hover aria-checked:bg-active"
              >
                <span
                  className={`mt-1.5 size-1.5 shrink-0 rounded-full ${status.mode === mode ? 'bg-foreground' : ''}`}
                />
                <span className="flex flex-col">
                  <span>{label}</span>
                  <span className="text-xs text-muted">{detail}</span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </Segment>
  );
}
