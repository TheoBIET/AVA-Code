import { ArrowCounterClockwiseIcon, PlayIcon, StopIcon, TerminalWindowIcon } from '@getnothing/icons';
import { memo, useState } from 'react';

import { serverLabel, type Tone } from '@/lib/design/canvasView';
import { showServerLog } from '@/lib/design/serverRuns';
import type { DesignServerConfig, ServerStatus } from '@/lib/design/types';

import { Button } from '../ui';

const DOT: Record<Tone, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  faint: 'bg-faint',
};

/** The command that starts the server, edited in place: Enter or leaving the field keeps it, Escape puts it back. */
export function CommandField({
  config,
  onSave,
  className = '',
}: {
  config: DesignServerConfig | null;
  onSave: (config: DesignServerConfig) => void;
  className?: string;
}) {
  const saved = config?.command ?? '';
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? saved;
  const save = () => {
    const command = value.trim();
    setDraft(null);
    if (config && command && command !== saved) onSave({ ...config, command });
  };
  return (
    <input
      aria-label="The command that starts the dev server"
      spellCheck={false}
      disabled={!config}
      value={value}
      placeholder="pnpm dev"
      onChange={(e) => setDraft(e.currentTarget.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          const el = e.currentTarget;
          setDraft(null);
          requestAnimationFrame(() => el.blur());
        }
      }}
      className={`h-7 min-w-0 rounded-control border border-transparent bg-transparent px-2 font-mono text-[12px] text-foreground transition-colors duration-[120ms] placeholder:text-faint hover:border-border-strong focus:border-accent focus:bg-panel focus:outline-none ${className}`}
    />
  );
}

/**
 * The design server over the canvas, top left: its state, where it answers, the command (edited in place), Start or
 * Stop, and its terminal. When it exited, the exit and its last lines show here, with Restart: the frames only point
 * at it. While it starts, a URL setting answered by another process (another session's server, a stale one) is said
 * under the bar rather than framed. When room is short, the address gives way first, then the command field narrows; the state keeps its word.
 */
function ServerBarView({
  projectId,
  server,
  config,
  onStart,
  onStop,
  onSaveConfig,
  compact = false,
}: {
  projectId: string;
  server: ServerStatus | null;
  config: DesignServerConfig | null;
  onStart: () => void;
  onStop: () => void;
  onSaveConfig: (config: DesignServerConfig) => void;
  /** The canvas is narrow: the address goes, the buttons keep their icons only. */
  compact?: boolean;
}) {
  const { text, tone } = serverLabel(server);
  const state = server?.state ?? 'stopped';
  const running = state === 'running' || state === 'starting';
  const exited = state === 'exited';
  const lines = exited ? (server?.log ?? []).slice(-6) : [];
  const startLabel = exited ? 'Restart' : 'Start';
  return (
    <div
      role="region"
      aria-label="Dev server"
      data-server-bar
      className="glass absolute top-2 left-2 z-20 flex max-w-[min(640px,calc(100%-16px))] flex-col rounded-glass p-1 text-[13px] glass-strong"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex min-w-0 items-center gap-1">
        <span className="flex min-w-0 shrink items-center gap-2 pr-1 pl-2">
          <span aria-hidden className={`size-2 shrink-0 rounded-full ${DOT[tone]}`} />
          <span className={`shrink-0 font-medium whitespace-nowrap ${exited ? 'text-danger' : ''}`}>{text}</span>
          {state === 'running' && server?.upstream && !compact && (
            <span className="min-w-0 truncate font-mono text-[12px] text-faint" title={server.upstream}>
              {server.upstream.replace(/^https?:\/\//, '')}
            </span>
          )}
        </span>
        <div aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
        <CommandField config={config} onSave={onSaveConfig} className={`shrink ${compact ? 'w-24' : 'w-40'}`} />
        {running ? (
          <Button
            variant="ghost"
            className="shrink-0"
            aria-label={compact ? 'Stop' : undefined}
            title={compact ? 'Stop' : undefined}
            onClick={onStop}
          >
            <StopIcon variant="fill" />
            {!compact && 'Stop'}
          </Button>
        ) : (
          <Button
            variant={exited ? 'secondary' : 'ghost'}
            className="shrink-0"
            aria-label={compact ? startLabel : undefined}
            title={compact ? startLabel : undefined}
            onClick={onStart}
            disabled={!config?.command}
          >
            {exited ? <ArrowCounterClockwiseIcon /> : <PlayIcon variant="fill" />}
            {!compact && startLabel}
          </Button>
        )}
        <Button
          variant="ghost"
          className="shrink-0"
          aria-label={compact ? 'Logs' : undefined}
          title={compact ? 'Logs' : undefined}
          disabled={!server || state === 'stopped'}
          onClick={() => server && showServerLog(projectId, server.folder)}
        >
          <TerminalWindowIcon />
          {!compact && 'Logs'}
        </Button>
      </div>
      {state === 'starting' && server?.error && (
        <p role="status" className="mx-1 mt-1 mb-0.5 px-2 py-1 text-[12px] leading-4 text-warning">
          {server.error}
        </p>
      )}
      {lines.length > 0 && (
        <pre className="mx-1 mt-1 mb-0.5 max-h-28 overflow-auto rounded-control bg-panel px-2 py-1.5 font-mono text-[11px] leading-4 whitespace-pre-wrap text-muted shadow-[inset_0_0_0_1px_var(--color-border)]">
          {lines.join('\n')}
        </pre>
      )}
    </div>
  );
}

/** Memoised: the canvas re-renders on every frame of a pan or zoom, this only when its props change. */
export const ServerBar = memo(ServerBarView);
