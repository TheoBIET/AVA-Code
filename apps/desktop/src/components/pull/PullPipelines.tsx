import {
  ArrowClockwiseIcon,
  ArrowSquareOutIcon,
  CheckCircleIcon,
  CircleDashedIcon,
  MinusCircleIcon,
  PlayIcon,
  StopIcon,
  TerminalIcon,
  XCircleIcon,
} from '@getnothing/icons';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  api,
  type CheckState,
  errorMessage,
  type Pipeline,
  type PipelineAction,
  type PipelineJob,
  type PullView,
} from '@/lib/api';
import { CHECK_TONES } from '@/lib/ci';
import { openExternal } from '@/lib/externalLinks';
import type { IconComponent } from '@/lib/icons';
import { notify } from '@/lib/notify';
import { stagesOf } from '@/lib/pullReview';
import { timeAgo } from '@/lib/time';

import { SkeletonList } from '../Skeleton';
import { IconButton } from '../ui';

const ICONS: Record<CheckState, IconComponent> = {
  none: CircleDashedIcon,
  pending: CircleDashedIcon,
  passing: CheckCircleIcon,
  failing: XCircleIcon,
  skipped: MinusCircleIcon,
};

/** Pipelines still running are looked at again this often while the tab is open. */
const RUNNING_EVERY = 15_000;

const ACTION_WORDS: Record<PipelineAction, string> = { retry: 'retry', cancel: 'cancel', play: 'start' };

function seconds(job: Pick<PipelineJob, 'startedAt' | 'completedAt'>): number | null {
  if (!job.startedAt) return null;
  const end = job.completedAt ? Date.parse(job.completedAt) : Date.now();
  const start = Date.parse(job.startedAt);
  return Number.isFinite(end - start) && end >= start ? Math.round((end - start) / 1000) : null;
}

/** A job's time: `42s`, `3m 05s`. */
function took(total: number): string {
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, '0')}s`;
}

function StateIcon({ state, label }: { state: CheckState; label: string }) {
  const Icon = ICONS[state];
  return <Icon role="img" aria-label={label} className={`size-3.5 shrink-0 ${CHECK_TONES[state]}`} />;
}

/**
 * The Pipelines tab: the pull request's GitHub Actions runs (or the merge request's GitLab pipelines), newest first,
 * their jobs by stage; a job's log opens under it; retry and cancel a pipeline or a job, start a manual one.
 */
export function PullPipelinesTab({ pull }: { pull: PullView }) {
  const [pipelines, setPipelines] = useState<Pipeline[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<{ job: string; text: string | null; error: string | null } | null>(null);

  const load = useCallback(
    () =>
      api.pullPipelines(pull.url).then(
        (list) => {
          setPipelines(list);
          setError(null);
        },
        (e: unknown) => setError(errorMessage(e)),
      ),
    [pull.url],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const running = pipelines?.some((p) => p.state === 'pending') ?? false;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), RUNNING_EVERY);
    return () => clearInterval(timer);
  }, [running, load]);

  async function act(kind: 'pipeline' | 'job', id: string, action: PipelineAction) {
    setBusy(`${kind}:${id}:${action}`);
    try {
      const next =
        kind === 'pipeline'
          ? await api.pullPipelineAction(pull.url, id, action)
          : await api.pullJobAction(pull.url, id, action);
      setPipelines(next);
    } catch (e) {
      notify.error(`Couldn’t ${ACTION_WORDS[action]} the ${kind}`, e);
    } finally {
      setBusy(null);
    }
  }

  async function openLog(job: PipelineJob) {
    if (log?.job === job.id) {
      setLog(null);
      return;
    }
    setLog({ job: job.id, text: null, error: null });
    try {
      const text = await api.pullJobLog(pull.url, job.id);
      setLog((l) => (l?.job === job.id ? { ...l, text } : l));
    } catch (e) {
      setLog((l) => (l?.job === job.id ? { ...l, error: errorMessage(e) } : l));
    }
  }

  if (error && !pipelines) return <p className="text-danger">{error}</p>;
  if (!pipelines) return <SkeletonList rows={4} label="Reading the pipelines" />;
  if (pipelines.length === 0) {
    return (
      <p className="text-muted">
        {pull.provider === 'gitlab'
          ? 'No pipeline ran for this merge request.'
          : 'No GitHub Actions run on its head commit.'}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-xs text-muted">
        <span>
          {pull.provider === 'gitlab' ? 'GitLab CI' : 'GitHub Actions'} · newest first
          {running && ' · looked at again every 15 seconds'}
        </span>
        <span className="flex-1" />
        <IconButton label="Look again" size="sm" onClick={() => void load()}>
          <ArrowClockwiseIcon />
        </IconButton>
      </div>
      {pipelines.map((pipeline) => (
        <section
          key={pipeline.id}
          aria-label={pipeline.name}
          className="flex flex-col gap-2 rounded-plate bg-panel px-3 py-2 shadow-[inset_0_0_0_1px_var(--color-border)]"
        >
          <header className="flex min-w-0 items-center gap-2">
            <StateIcon state={pipeline.state} label={pipeline.status} />
            <span className="truncate font-medium text-foreground">{pipeline.name}</span>
            <span className="text-xs text-muted">{pipeline.status.replaceAll('_', ' ')}</span>
            {pipeline.event && <span className="text-xs text-faint">{pipeline.event.replaceAll('_', ' ')}</span>}
            {pipeline.createdAt && <span className="text-xs text-faint">{timeAgo(pipeline.createdAt)}</span>}
            <span className="flex-1" />
            {pipeline.canRetry && (
              <IconButton
                label={pipeline.state === 'failing' ? 'Retry the failed jobs' : 'Run it again'}
                size="sm"
                disabled={busy !== null}
                onClick={() => void act('pipeline', pipeline.id, 'retry')}
              >
                <ArrowClockwiseIcon />
              </IconButton>
            )}
            {pipeline.canCancel && (
              <IconButton
                label="Cancel it"
                size="sm"
                disabled={busy !== null}
                onClick={() => void act('pipeline', pipeline.id, 'cancel')}
              >
                <StopIcon />
              </IconButton>
            )}
            {pipeline.url && (
              <IconButton label="Open on the site" size="sm" onClick={() => void openExternal(pipeline.url ?? '')}>
                <ArrowSquareOutIcon />
              </IconButton>
            )}
          </header>
          {stagesOf(pipeline).map((stage) => (
            <div key={stage.name ?? ''} className="flex flex-col gap-0.5">
              {stage.name && <h4 className="text-[11px] tracking-wide text-faint uppercase">{stage.name}</h4>}
              <ul className="flex flex-col">
                {stage.jobs.map((job) => {
                  const time = seconds(job);
                  return (
                    <li key={job.id} className="flex flex-col">
                      <div className="flex min-w-0 items-center gap-2 rounded px-1 py-0.5 hover:bg-hover">
                        <StateIcon state={job.state} label={job.status} />
                        <button
                          type="button"
                          aria-expanded={log?.job === job.id}
                          onClick={() => void openLog(job)}
                          className="min-w-0 flex-1 truncate text-left text-[13px] text-foreground"
                          title="Show its log"
                        >
                          {job.name}
                        </button>
                        <span className="text-xs text-faint">{job.status.replaceAll('_', ' ')}</span>
                        {time !== null && <span className="num text-xs text-faint">{took(time)}</span>}
                        <IconButton label="Its log" size="sm" onClick={() => void openLog(job)}>
                          <TerminalIcon />
                        </IconButton>
                        {job.canPlay && (
                          <IconButton
                            label="Start this manual job"
                            size="sm"
                            disabled={busy !== null}
                            onClick={() => void act('job', job.id, 'play')}
                          >
                            <PlayIcon />
                          </IconButton>
                        )}
                        {job.canRetry && (
                          <IconButton
                            label="Retry this job"
                            size="sm"
                            disabled={busy !== null}
                            onClick={() => void act('job', job.id, 'retry')}
                          >
                            <ArrowClockwiseIcon />
                          </IconButton>
                        )}
                        {job.canCancel && (
                          <IconButton
                            label="Cancel this job"
                            size="sm"
                            disabled={busy !== null}
                            onClick={() => void act('job', job.id, 'cancel')}
                          >
                            <StopIcon />
                          </IconButton>
                        )}
                      </div>
                      {log?.job === job.id && <JobLog text={log.text} error={log.error} />}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

/** A job's log, scrolled to its end, where a failure is. */
function JobLog({ text, error }: { text: string | null; error: string | null }) {
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text]);
  if (error) return <p className="px-6 py-1 text-xs text-danger">{error}</p>;
  if (text === null) return <SkeletonList rows={3} label="Reading the log" />;
  return (
    <pre
      ref={box}
      className="mx-1 my-1 max-h-80 overflow-auto rounded-plate bg-well px-3 py-2 font-mono text-[11.5px] leading-[1.45] whitespace-pre text-foreground select-text"
    >
      {text || 'The log is empty.'}
    </pre>
  );
}
