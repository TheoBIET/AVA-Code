import { ArrowLeftIcon, ArrowLineDownIcon, MagnifyingGlassIcon, RobotIcon } from '@getnothing/icons';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useRef, useState } from 'react';

import { type RailwayDeployment, type RailwayLogKind, type RailwayLogLine, api, errorMessage } from '@/lib/api';
import { notify } from '@/lib/notify';
import { agentReport, isFailure, isRunning, statusOf } from '@/lib/railway';
import { timeAgo } from '@/lib/time';

import { Tabs } from '../Tabs';
import { Button, IconButton, Input } from '../ui';

const ROW = 18;
const TONES: Record<RailwayLogLine['severity'], string> = {
  error: 'bg-danger/8 text-danger',
  warn: 'text-warning',
  debug: 'text-faint',
  info: 'text-foreground/90',
};

function emptyText(query: string, kind: RailwayLogKind, status: string): string {
  if (query) return 'No line matches.';
  return kind === 'deploy' && status === 'FAILED' ? 'The build failed: it never ran.' : 'No logs.';
}
const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** One line on screen: a log line's message is cut at its line breaks, each piece keeps its level. */
type Shown = { key: number; at: string; text: string; severity: RailwayLogLine['severity']; first: boolean };

/**
 * A deployment's build and deploy logs: monospaced, virtualised, searchable, coloured by level, followed every 3 s while
 * the deployment builds, deploys or runs. "Copy for an agent" copies the end of the log with what failed and where.
 */
export function RailwayLogs({
  railwayId,
  project,
  environment,
  service,
  deployment,
  latest,
  onBack,
}: {
  railwayId: string;
  project: string;
  environment: string;
  service: string;
  deployment: RailwayDeployment;
  /** The service's latest deployment: its deploy logs are live while it runs. */
  latest: boolean;
  onBack: () => void;
}) {
  const failedBuild = deployment.status === 'FAILED' || deployment.status === 'BUILDING';
  const [kind, setKind] = useState<RailwayLogKind>(failedBuild || isRunning(deployment.status) ? 'build' : 'deploy');
  const [lines, setLines] = useState<RailwayLogLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [stuck, setStuck] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);

  const live = isRunning(deployment.status) || (kind === 'deploy' && latest && deployment.status === 'SUCCESS');

  useEffect(() => {
    let gone = false;
    let timer = 0;
    let last: string | null = null;
    const seen = new Set<string>();
    const add = (more: RailwayLogLine[]) => {
      const fresh = more.filter((l) => {
        const key = `${l.timestamp}\u0000${l.message}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (fresh.length > 0) last = fresh.at(-1)?.timestamp ?? last;
      return fresh;
    };
    setLines(null);
    setError(null);
    void api.railwayLogs(railwayId, deployment.id, kind, null).then(
      (first) => {
        if (gone) return;
        setLines(add(first));
        if (!live) return;
        const follow = () => {
          timer = window.setTimeout(() => {
            if (!document.hasFocus()) return follow();
            void api
              .railwayLogs(railwayId, deployment.id, kind, last)
              .then((more) => {
                if (gone) return;
                const fresh = add(more);
                if (fresh.length) setLines((before) => [...(before ?? []), ...fresh]);
              })
              // Offline for a moment: the next poll, three seconds later, tries again.
              .catch(() => {})
              .finally(() => !gone && follow());
          }, 3000);
        };
        follow();
      },
      (e: unknown) => !gone && setError(errorMessage(e)),
    );
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [railwayId, deployment.id, kind, live]);

  const shown = useMemo(() => {
    const out: Shown[] = [];
    const needle = query.trim().toLowerCase();
    for (const line of lines ?? []) {
      const pieces = line.message.split('\n');
      pieces.forEach((text, i) => {
        if (needle && !text.toLowerCase().includes(needle)) return;
        out.push({ key: out.length, at: line.timestamp, text, severity: line.severity, first: i === 0 });
      });
    }
    return out;
  }, [lines, query]);
  const errors = useMemo(() => (lines ?? []).filter((l) => l.severity === 'error').length, [lines]);

  const virtual = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW,
    overscan: 30,
  });

  // Keeps to the end while it is followed and the user has not scrolled up.
  useEffect(() => {
    if (stuck && shown.length) virtual.scrollToIndex(shown.length - 1, { align: 'end' });
  }, [shown.length, stuck, virtual]);

  const copy = () => {
    if (!lines?.length) return;
    const text = agentReport({ project, environment, service, deployment, kind, lines });
    void navigator.clipboard.writeText(text).then(
      () => notify.success('Copied for an agent', 'Paste it to Claude Code or Codex in the repository.'),
      (e: unknown) => notify.error('Couldn’t copy the logs', e),
    );
  };

  const status = statusOf(deployment.status);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 px-3 pt-3 pb-2">
        <IconButton label="Back to the deployments" size="sm" onClick={onBack}>
          <ArrowLeftIcon />
        </IconButton>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-2">
            <span className={`size-2 shrink-0 rounded-full ${status.dot}`} />
            <span className={`shrink-0 font-medium ${status.tone === 'danger' ? 'text-danger' : ''}`}>
              {status.label}
            </span>
            <span className="min-w-0 truncate text-muted">{deployment.commitMessage ?? deployment.reason ?? ''}</span>
          </span>
          <span className="truncate text-xs text-faint">
            {[deployment.commitHash?.slice(0, 7), deployment.author, timeAgo(deployment.createdAt)]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
      </div>
      <div className="flex items-center gap-2 px-3 pb-2">
        <Tabs
          label="Logs"
          value={kind}
          options={[
            { id: 'build', label: 'Build' },
            { id: 'deploy', label: 'Deploy' },
          ]}
          onChange={setKind}
        />
        <div className="relative min-w-0 flex-1">
          <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-faint" />
          <Input
            aria-label="Search the logs"
            placeholder="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-7 w-full pl-7 text-xs"
          />
        </div>
        <Button
          variant={isFailure(deployment.status) ? 'primary' : 'secondary'}
          onClick={copy}
          disabled={!lines?.length}
          title="Copies the service, the commit and the end of these logs, to paste to Claude Code or Codex"
        >
          <RobotIcon />
          Copy for an agent
        </Button>
      </div>
      <div className="flex items-center gap-2 border-y border-border px-3 py-1 text-[11px] text-faint">
        <span className="num">
          {lines === null ? 'Reading…' : `${shown.length} ${query ? 'matching lines' : 'lines'}`}
        </span>
        {errors > 0 && <span className="num text-danger">{errors === 1 ? '1 error' : `${errors} errors`}</span>}
        {live && (
          <span className="ml-auto flex items-center gap-1.5">
            <span className="size-1.5 animate-pulse rounded-full bg-success motion-reduce:animate-none" />
            Following
          </span>
        )}
        {!stuck && (
          <button
            type="button"
            onClick={() => setStuck(true)}
            className={`flex items-center gap-1 text-muted hover:text-foreground ${live ? '' : 'ml-auto'}`}
          >
            <ArrowLineDownIcon className="size-3" /> To the end
          </button>
        )}
      </div>
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-auto bg-window/60 py-1 font-mono text-[12px] leading-[18px]"
        onScroll={(e) => {
          const el = e.currentTarget;
          setStuck(el.scrollHeight - el.scrollTop - el.clientHeight < ROW * 2);
        }}
      >
        {error && <p className="px-3 py-2 font-sans text-[13px] text-danger">{error}</p>}
        {lines !== null && shown.length === 0 && !error && (
          <p className="px-3 py-2 font-sans text-[13px] text-muted">{emptyText(query, kind, deployment.status)}</p>
        )}
        <div className="relative w-full" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map((item) => {
            const line = shown[item.index];
            if (!line) return null;
            const tone = TONES[line.severity];
            return (
              <div
                key={item.key}
                className={`absolute left-0 flex w-full min-w-max gap-3 px-3 whitespace-pre ${tone}`}
                style={{ top: item.start, height: ROW }}
              >
                <span className="num w-14 shrink-0 text-faint select-none">
                  {line.first ? time.format(new Date(line.at)) : ''}
                </span>
                <span>{line.text || ' '}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
