import { AGENT_NAMES } from '@ava/ui/types.ts';

import type { AgentEvent, AgentKind, LimitFallback, LimitStop } from './api';

/*
 * Usage limits hit by the agents, read from their events (limits.rs): pure, for the tests. `limits.ts` has the
 * fallbacks' store and the handover.
 */

/** The event kind of a limit, and the ones that end it. */
export const LIMIT_EVENT = 'limited';
const ENDS = new Set(['prompt', 'started']);
/** A limit older than this is history. */
const WINDOW = 24 * 60 * 60_000;

/** A limit an agent hit in a folder. */
export type LimitHit = {
  folder: string;
  projectId: string | null;
  agent: AgentKind;
  account: string | null;
  /** As the agent said it: "You've hit your limit · resets 6pm (Europe/Paris)". */
  message: string;
  resets: string | null;
  at: number;
  taskId: string | null;
  /** AVA can resume the agent when the limit resets (limit_resume.rs). */
  resumable: boolean;
  /** When it will: null while nobody asked it to. */
  resumesAt: number | null;
};

/** When the limit lifts, as the message says it (limits.rs `resets`). */
export function resetsOf(message: string): string | null {
  const lower = message.toLowerCase();
  for (const cue of ['resets at ', 'resets ', 'try again at ', 'try again in ', 'reset at ']) {
    const at = lower.indexOf(cue);
    if (at < 0) continue;
    const rest = message.slice(at + cue.length);
    const end = rest.search(/[·|\n]/);
    let when = (end < 0 ? rest : rest.slice(0, end))
      .trim()
      .replace(/[.,)]+$/, '')
      .trim();
    if (when.includes('(') && !when.includes(')')) when += ')';
    if (when) return cue.endsWith('in ') ? `in ${when}` : when;
  }
  return null;
}

/** The folders whose agent is stopped by a limit, from the events (any order). */
export function limitHits(events: AgentEvent[], now = Date.now()): Map<string, LimitHit> {
  const last = new Map<string, AgentEvent>();
  for (const e of [...events].sort((a, b) => a.at - b.at || a.id - b.id)) {
    if (e.cwd && (e.kind === LIMIT_EVENT || ENDS.has(e.kind))) last.set(e.cwd, e);
  }
  const hits = new Map<string, LimitHit>();
  for (const [folder, e] of last) {
    if (e.kind !== LIMIT_EVENT || now - e.at > WINDOW) continue;
    const message = e.detail?.trim() || 'Usage limit reached';
    hits.set(folder, {
      folder,
      projectId: e.projectId,
      agent: e.runtime ?? 'claude',
      account: e.account ?? null,
      message,
      resets: resetsOf(message),
      at: e.at,
      taskId: e.taskId,
      resumable: false,
      resumesAt: null,
    });
  }
  return hits;
}

/** A stop and the event of its limit are recorded within this of each other. */
const TOGETHER = 60_000;

/**
 * A hit with what AVA can do of it once the limit resets. One that waits stays a hit whatever its folder's events say
 * (another agent prompted there, a restart that forgot yesterday's), so "Resumes at 15:00" and its Cancel always show.
 */
export function withStops(hits: Map<string, LimitHit>, stops: LimitStop[]): Map<string, LimitHit> {
  const all = new Map(hits);
  for (const stop of stops) {
    const hit = hits.get(stop.folder);
    if (!stop.waiting) {
      const shown = all.get(stop.folder);
      if (shown && hit && stop.at >= hit.at - TOGETHER) all.set(stop.folder, { ...shown, resumable: true });
      continue;
    }
    all.set(stop.folder, {
      folder: stop.folder,
      projectId: stop.projectId,
      agent: stop.agent,
      account: stop.account,
      message: stop.message,
      resets: resetsOf(stop.message),
      at: stop.at,
      taskId: hit?.taskId ?? null,
      resumable: true,
      resumesAt: stop.resetsAt,
    });
  }
  return all;
}

/** "Resumes at 15:00", "Resumes tomorrow at 02:00", "Resumes Fri 18 Dec at 09:00". */
export function resumesLabel(at: number, now = Date.now()): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(date) - midnight(new Date(now))) / 86_400_000);
  if (days <= 0) return `Resumes at ${time}`;
  if (days === 1) return `Resumes tomorrow at ${time}`;
  const day = date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
  return `Resumes ${day} at ${time}`;
}

/** "Claude Code hit its usage limit · resets 6pm", or "… · Resumes at 18:00" when it will by itself. */
export function limitLabel(hit: Pick<LimitHit, 'agent' | 'resets' | 'resumesAt'>): string {
  if (hit.resumesAt !== null) return `${AGENT_NAMES[hit.agent]} hit its usage limit · ${resumesLabel(hit.resumesAt)}`;
  return `${AGENT_NAMES[hit.agent]} hit its usage limit${hit.resets ? ` · resets ${hit.resets}` : ''}`;
}

/** A fallback's second line in a menu: how much of it is used. */
export function fallbackHint(f: LimitFallback): string {
  return f.usedPercent === null ? 'usage unknown' : `${Math.round(f.usedPercent)}% used`;
}
