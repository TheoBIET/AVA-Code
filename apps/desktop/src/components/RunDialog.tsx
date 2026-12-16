import { StopCircleIcon, WarningIcon, WrenchIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { AGENT_NAMES, api, errorMessage, type Project, type Run, type RunEntry } from '@/lib/api';
import { finished, RUN_STATUS_LABELS, RUN_STATUS_TONES, runDuration, skipReason } from '@/lib/automations';
import { formatAgo, formatCost, formatCount, shortPath } from '@/lib/format';
import { optimistic } from '@/lib/optimistic';
import { keyOf } from '@/lib/tasks';

import { AgentMark } from './AgentMark';
import { MarkdownEditor } from './MarkdownEditor';
import { SkeletonList } from './Skeleton';
import { Button } from './ui';

/**
 * A run as it went: its outcome (the final message, or why it failed), where and how long it worked, what it cost, then
 * its transcript (what the agent wrote and the tools it called), read again while it runs.
 */
export function RunDialog({ run, project, onClose }: { run: Run; project: Project | null; onClose: () => void }) {
  const [entries, setEntries] = useState<RunEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = !finished(run.status);

  useEffect(() => {
    let gone = false;
    const read = () =>
      api.runTranscript(run.id).then(
        (list) => !gone && setEntries(list),
        (e: unknown) => !gone && setError(errorMessage(e)),
      );
    void read();
    if (!live) return () => void (gone = true);
    const id = window.setInterval(() => void read(), 3000);
    return () => {
      gone = true;
      window.clearInterval(id);
    };
  }, [run.id, live]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const task = project && run.taskId ? project.tasks.find((t) => t.id === run.taskId) : undefined;
  const facts = [
    [AGENT_NAMES[run.agent], run.model].filter(Boolean).join(' · '),
    run.status === 'skipped'
      ? formatAgo(run.createdAt / 1000)
      : `started ${formatAgo((run.startedAt ?? run.createdAt) / 1000)}`,
    runDuration(run),
    run.costUsd !== null ? formatCost(run.costUsd) : null,
    run.inputTokens !== null ? `${formatCount(run.inputTokens)} in, ${formatCount(run.outputTokens ?? 0)} out` : null,
    run.turns !== null ? `${run.turns} turns` : null,
    run.attempt > 1 ? `try ${run.attempt}` : null,
  ].filter(Boolean);

  return (
    <div
      className="fixed inset-0 z-[60] grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="run-title"
        className="glass relative flex max-h-[88vh] w-full max-w-2xl animate-sheet flex-col rounded-sheet glass-strong"
      >
        <header className="flex items-start gap-3 px-5 pt-5 pb-3">
          <AgentMark kind={run.agent} size={28} state={live ? 'working' : 'idle'} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 id="run-title" className="truncate text-[15px] font-semibold">
              {run.title}
            </h2>
            <p className="num text-xs text-muted">
              <span className={`font-medium ${RUN_STATUS_TONES[run.status]}`}>{RUN_STATUS_LABELS[run.status]}</span>
              {' · '}
              {facts.join(' · ')}
            </p>
            {(run.cwd || task) && (
              <p className="truncate text-xs text-faint">
                {task && project && `${keyOf(project, task)} · ${task.title}`}
                {task && run.cwd && ' · '}
                {run.cwd && <span className="font-mono text-[11.5px]">{shortPath(run.cwd)}</span>}
                {run.branch && <span className="font-mono text-[11.5px]"> ({run.branch})</span>}
              </p>
            )}
          </div>
          {live && (
            <Button
              variant="danger"
              onClick={() => void optimistic({ call: () => api.cancelRun(run.id), error: 'Couldn’t cancel the run' })}
            >
              <StopCircleIcon /> Cancel
            </Button>
          )}
        </header>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-5">
          {run.error && (
            <p className="flex items-start gap-2 rounded-plate bg-danger/8 px-3 py-2 text-danger">
              <WarningIcon className="mt-0.5 size-3.5 shrink-0" />
              {run.error}
            </p>
          )}
          {run.status === 'skipped' && (
            <p className="rounded-plate bg-plate-2 px-3 py-2 text-muted">
              Skipped: {skipReason(run)}. Its precheck found it, so no agent ran and no token was spent
              {(run.skips ?? 1) > 1 ? `, ${run.skips} times in a row` : ''}.
            </p>
          )}
          {run.result && run.status !== 'skipped' && (
            <section className="rounded-plate bg-panel px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-border)]">
              <MarkdownEditor readOnly label="The final message" value={run.result} />
            </section>
          )}
          {run.status !== 'skipped' && (
            <>
              <details className="group">
                <summary className="cursor-default text-xs text-muted select-none hover:text-foreground">
                  The prompt
                </summary>
                <div className="mt-2 rounded-plate bg-plate-2 px-4 py-3">
                  <MarkdownEditor readOnly label="The prompt" value={run.prompt} />
                </div>
              </details>
              <section className="flex flex-col gap-2">
                <h3 className="text-xs text-muted">Transcript</h3>
                {error && <p className="text-danger">{error}</p>}
                {!entries && !error && <SkeletonList rows={4} label="Reading the transcript" />}
                {entries?.length === 0 && (
                  <p className="text-muted">{live ? 'Nothing yet: it is starting.' : 'Nothing was written.'}</p>
                )}
                {entries && entries.length > 0 && (
                  <ol className="flex flex-col gap-2">
                    {entries.map((entry, i) => (
                      // oxlint-disable-next-line react/no-array-index-key -- a transcript only grows: its order is its identity
                      <li key={i}>
                        <EntryView entry={entry} />
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function EntryView({ entry }: { entry: RunEntry }) {
  switch (entry.kind) {
    case 'attempt':
      return (
        <p className="flex items-center gap-2 text-[11px] text-faint">
          <span className="h-px flex-1 bg-border" />
          {entry.text}
          <span className="h-px flex-1 bg-border" />
        </p>
      );
    case 'tool':
      return (
        <p className="flex min-w-0 items-center gap-2 text-xs text-muted">
          <WrenchIcon className="size-3 shrink-0 text-faint" />
          <span className="shrink-0 font-medium text-foreground">{entry.title}</span>
          <span className="truncate font-mono text-[11.5px]">{entry.text}</span>
        </p>
      );
    case 'error':
      return <p className="text-xs text-danger">{entry.text}</p>;
    case 'text':
      return <MarkdownEditor readOnly label="What the agent wrote" value={entry.text} />;
  }
}
