import { AGENT_NAMES } from '@ava/ui/types.ts';

import type { AgentEvent, AgentKind, LimitFallback } from './api';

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
    });
  }
  return hits;
}

/** "Claude Code hit its usage limit · resets 6pm". */
export function limitLabel(hit: Pick<LimitHit, 'agent' | 'resets'>): string {
  return `${AGENT_NAMES[hit.agent]} hit its usage limit${hit.resets ? ` · resets ${hit.resets}` : ''}`;
}

/** A fallback's second line in a menu: how much of it is used. */
export function fallbackHint(f: LimitFallback): string {
  return f.usedPercent === null ? 'usage unknown' : `${Math.round(f.usedPercent)}% used`;
}
