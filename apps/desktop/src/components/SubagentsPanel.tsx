import {
  CaretRightIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  FileTextIcon,
  FlowArrowIcon,
  ProhibitIcon,
  XCircleIcon,
  XIcon,
} from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { AGENT_NAMES, errorMessage, type Subagent, type SubagentStatus, type SubagentStep, api } from '@/lib/api';
import type { IconComponent } from '@/lib/icons';
import { usePoppedOut } from '@/lib/popout';
import { subagentDuration, subagentTokens } from '@/lib/subagentFormat';
import { useSubagents } from '@/lib/subagents';

import { IconButton } from './ui';

const OPEN_KEY = 'ava.subagents.open';

const STATUS: Record<SubagentStatus, { icon: IconComponent; word: string; tone: string }> = {
  running: { icon: CircleNotchIcon, word: 'Running', tone: 'text-accent-text' },
  done: { icon: CheckCircleIcon, word: 'Done', tone: 'text-success' },
  failed: { icon: XCircleIcon, word: 'Failed', tone: 'text-danger' },
  stopped: { icon: ProhibitIcon, word: 'Stopped', tone: 'text-faint' },
};

/** The time now, every second while something runs. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  return now;
}

function StatusIcon({ status, className = '' }: { status: SubagentStatus; className?: string }) {
  const { icon: Icon, word, tone } = STATUS[status];
  return (
    <span title={word} className={`grid shrink-0 place-items-center ${tone} ${className}`}>
      <Icon className={`size-3.5 ${status === 'running' ? 'animate-spin motion-reduce:animate-none' : ''}`} />
      <span className="sr-only">{word}</span>
    </span>
  );
}

/** A step on one line: the tool and what it was about, or what was said. */
function StepLine({ step }: { step: SubagentStep }) {
  if (step.kind === 'tool') {
    return (
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className="shrink-0 font-medium text-foreground/80">{step.tool}</span>
        <span className="truncate font-mono text-[11.5px]">{step.text}</span>
      </span>
    );
  }
  return <span className="truncate">{step.text}</span>;
}

/**
 * The subagents a session's agent launched (Claude Code's Agent tool, Codex's spawned threads), over its terminal or
 * chat: a line that folds open into one row each, with its state, type, time and tokens and what it did last, live.
 * A row opens its whole transcript, read-only. Nothing shows while the agent launched none.
 */
export function SubagentsPanel({ folder, tab = null }: { folder: string | null; tab?: string | null }) {
  // The pane went to a pop-out window: the panel goes with it.
  const popped = usePoppedOut(tab);
  const found = useSubagents(popped ? null : folder);
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== 'closed');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [reading, setReading] = useState<Subagent | null>(null);
  const subagents = found?.subagents ?? [];
  const running = subagents.filter((s) => s.status === 'running').length;
  const now = useNow(running > 0);
  if (!folder || popped || subagents.length === 0) return null;

  function toggle() {
    setOpen(!open);
    localStorage.setItem(OPEN_KEY, open ? 'closed' : 'open');
  }

  return (
    <section aria-label="Subagents" className="shrink-0 border-b border-border bg-panel text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex h-8 w-full items-center gap-2 px-3 text-muted hover:text-foreground"
      >
        <CaretRightIcon className={`size-3.5 shrink-0 transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
        <FlowArrowIcon className="size-3.5 shrink-0" />
        <span className="font-medium text-foreground">Subagents</span>
        <span className="num text-faint">{subagents.length}</span>
        {running > 0 && (
          <span className="flex items-center gap-1 text-accent-text">
            <span className="text-faint">·</span>
            <span className="num">{running}</span> running
          </span>
        )}
        {found?.agent && <span className="ml-auto text-faint">{AGENT_NAMES[found.agent]}</span>}
      </button>
      {open && (
        <ul className="max-h-[38vh] overflow-y-auto pb-1">
          {subagents.map((s) => (
            <SubagentRow
              key={s.id}
              subagent={s}
              now={now}
              expanded={expanded === s.id}
              onToggle={() => setExpanded(expanded === s.id ? null : s.id)}
              onRead={() => setReading(s)}
            />
          ))}
        </ul>
      )}
      {reading && <TranscriptSheet folder={folder} subagent={reading} now={now} onClose={() => setReading(null)} />}
    </section>
  );
}

function SubagentRow({
  subagent: s,
  now,
  expanded,
  onToggle,
  onRead,
}: {
  subagent: Subagent;
  now: number;
  expanded: boolean;
  onToggle: () => void;
  onRead: () => void;
}) {
  const last = s.last.at(-1);
  const duration = subagentDuration(s, now);
  const tokens = subagentTokens(s.tokens);
  return (
    <li className="group/sub">
      <div className="flex items-start gap-1 px-1.5">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-start gap-2 rounded-control px-1.5 py-1.5 text-left hover:bg-hover"
        >
          <StatusIcon status={s.status} className="mt-px h-4" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="truncate font-medium text-foreground">{s.description}</span>
              {s.agentType && <span className="shrink-0 text-faint">{s.agentType}</span>}
              {s.background && <span className="hidden shrink-0 text-faint @[520px]:inline">background</span>}
              <span className="ml-auto flex shrink-0 items-baseline gap-2 text-faint">
                {s.toolUses !== null && s.toolUses > 0 && (
                  <span className="num" title="Tool calls">
                    {s.toolUses} tools
                  </span>
                )}
                {tokens && <span className="num">{tokens}</span>}
                {duration && <span className="num w-14 text-right">{duration}</span>}
              </span>
            </span>
            {!expanded && last && (
              <span className="flex min-w-0 text-muted">
                <StepLine step={last} />
              </span>
            )}
          </span>
        </button>
        <IconButton
          label="Open its transcript"
          size="sm"
          onClick={onRead}
          className="mt-1 opacity-0 group-hover/sub:opacity-100 focus-visible:opacity-100"
        >
          <FileTextIcon className="size-3.5" />
        </IconButton>
      </div>
      {expanded && (
        <ol className="mb-1.5 ml-[34px] flex flex-col gap-1 border-l border-border pr-3 pl-3 text-muted">
          {s.last.map((step, i) => (
            <li key={`${step.at ?? ''}-${i}`} className="flex min-w-0">
              {step.kind === 'prompt' ? (
                <span className="line-clamp-2 text-foreground/80">{step.text}</span>
              ) : (
                <StepLine step={step} />
              )}
            </li>
          ))}
          <li>
            <button type="button" onClick={onRead} className="text-accent-text hover:underline">
              Open the whole transcript
            </button>
          </li>
        </ol>
      )}
    </li>
  );
}

/** A subagent's whole transcript, read-only: what it was asked, said and did. */
function TranscriptSheet({
  folder,
  subagent: s,
  now,
  onClose,
}: {
  folder: string;
  subagent: Subagent;
  now: number;
  onClose: () => void;
}) {
  const [steps, setSteps] = useState<SubagentStep[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    api.subagentTranscript(folder, s.id).then(
      (found) => !cancelled && setSteps(found),
      (e: unknown) => !cancelled && setError(errorMessage(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [folder, s.id]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  const duration = subagentDuration(s, now);
  const tokens = subagentTokens(s.tokens);
  const facts = [STATUS[s.status].word, s.agentType, s.model, duration, tokens].filter(Boolean).join(' · ');
  return (
    <div
      className="fixed inset-0 z-50 grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Transcript of ${s.description}`}
        className="glass relative flex max-h-[82vh] w-full max-w-2xl animate-sheet flex-col rounded-sheet glass-strong"
      >
        <header className="flex items-start gap-2.5 px-5 pt-4 pb-3">
          <StatusIcon status={s.status} className="mt-1" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="truncate text-[15px] font-semibold">{s.description}</h2>
            <p className="num text-xs text-muted">{facts}</p>
          </div>
          <IconButton label="Close" onClick={onClose}>
            <XIcon className="size-4" />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
          {error && <p className="text-danger">{error}</p>}
          {!error && steps === null && <p className="text-muted">Reading its transcript…</p>}
          {steps?.length === 0 && <p className="text-muted">It has said nothing yet.</p>}
          <ol className="flex flex-col gap-2.5">
            {steps?.map((step, i) => (
              <li key={`${step.at ?? ''}-${i}`}>
                {step.kind === 'prompt' && (
                  <div className="rounded-plate bg-plate-2 px-3 py-2 text-read whitespace-pre-wrap">{step.text}</div>
                )}
                {step.kind === 'text' && <p className="text-read whitespace-pre-wrap">{step.text}</p>}
                {step.kind === 'tool' && (
                  <p className="flex min-w-0 items-baseline gap-2 text-muted">
                    <span className="shrink-0 rounded-chip bg-hover px-1.5 text-xs leading-5 font-medium text-foreground/80">
                      {step.tool}
                    </span>
                    <span className="min-w-0 font-mono text-[11.5px] break-all">{step.text}</span>
                  </p>
                )}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}
