import { AGENT_NAMES } from '@ava/ui/types.ts';

import type { Delegation, DelegationStats, DelegationStatus, Session } from './api';

/*
 * Delegations' pure logic (delegations.rs), apart from the hook (`delegations.ts`) so the tests run it without Tauri:
 * their state in words, where children nest in the sidebar, and their numbers.
 */

/** A delegation's state in a word, and the colour it says it in. */
export const DELEGATION_WORDS: Record<DelegationStatus, { word: string; tone: string }> = {
  queued: { word: 'Queued', tone: 'text-faint' },
  running: { word: 'Working', tone: 'text-accent-text' },
  verifying: { word: 'Checking', tone: 'text-accent-text' },
  reviewing: { word: 'In review', tone: 'text-accent-text' },
  passed: { word: 'Passed', tone: 'text-success' },
  failed: { word: 'Failed', tone: 'text-danger' },
  needsYou: { word: 'Needs you', tone: 'text-warning' },
  cancelled: { word: 'Cancelled', tone: 'text-faint' },
};

/** Not finished: it may still change files. */
export function isLive(status: DelegationStatus): boolean {
  return status !== 'passed' && status !== 'failed' && status !== 'cancelled';
}

/** The agent a child runs on, as people read it: `Codex · gpt-5.5`. */
export function childLabel(d: Delegation): string {
  return d.model ? `${AGENT_NAMES[d.agent]} · ${d.model}` : AGENT_NAMES[d.agent];
}

/** Where a session sits in the sidebar: on its own, as a child of a lead's session, or of a lead with no session. */
export type Nested = {
  /** The sessions on their own, in order, each followed by its children. */
  rows: { session: Session; delegation: Delegation | null; depth: number }[];
  /** Children of a lead on the project's folder (the orchestrator, an agent there): under the folder. */
  underFolder: { session: Session; delegation: Delegation }[];
  /** Children whose lead has no session here (Home's lead): a group per lead. */
  orphans: { lead: string; leadName: string; children: { session: Session; delegation: Delegation }[] }[];
};

/**
 * Puts each delegation's child session under its lead: the session on the lead's branch, else a group of its own
 * per lead. Sessions no delegation made keep their place.
 */
export function nest(sessions: Session[], delegations: Delegation[], folderBranch: string | null): Nested {
  const byPath = new Map<string, Delegation>();
  // Newest first: a worktree reused by a later delegation shows the latest.
  for (const d of delegations) if (d.path && !byPath.has(d.path)) byPath.set(d.path, d);
  const children = new Map<string, Session[]>();
  const orphans = new Map<string, Nested['orphans'][number]>();
  const underFolder: Nested['underFolder'] = [];
  const branches = new Set(sessions.map((s) => s.branch));
  const top: Session[] = [];
  for (const session of sessions) {
    const d = byPath.get(session.path);
    const lead = d?.leadBranch ?? null;
    if (d && lead && lead !== session.branch && branches.has(lead)) {
      children.set(lead, [...(children.get(lead) ?? []), session]);
    } else if (d && lead && lead === folderBranch) {
      underFolder.push({ session, delegation: d });
    } else if (d && !lead) {
      const group = orphans.get(d.lead) ?? { lead: d.lead, leadName: d.leadName, children: [] };
      group.children.push({ session, delegation: d });
      orphans.set(d.lead, group);
    } else {
      top.push(session);
    }
  }
  const rows: Nested['rows'] = [];
  const add = (session: Session, depth: number, seen: Set<string>) => {
    rows.push({ session, delegation: byPath.get(session.path) ?? null, depth });
    if (!session.branch || seen.has(session.branch)) return;
    seen.add(session.branch);
    for (const child of children.get(session.branch) ?? []) add(child, Math.min(depth + 1, 2), seen);
  };
  const seen = new Set<string>();
  for (const session of top) add(session, 0, seen);
  return { rows, underFolder, orphans: [...orphans.values()] };
}

/** The numbers of a list of delegations, as `delegations::stats` counts them (the browser preview's backend). */
export function delegationStats(list: Delegation[]): DelegationStats {
  const count = (status: DelegationStatus) => list.filter((d) => d.status === status).length;
  const passed = count('passed');
  const failed = count('failed');
  const times = list
    .filter((d) => (d.status === 'passed' || d.status === 'failed') && d.endedAt !== null)
    .map((d) => Math.floor(((d.endedAt ?? 0) - (d.startedAt ?? d.createdAt)) / 1000))
    .sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  let median: number | null = null;
  if (times.length % 2) median = times[mid] ?? 0;
  else if (times.length) median = Math.floor(((times[mid - 1] ?? 0) + (times[mid] ?? 0)) / 2);
  return {
    total: list.length,
    live: list.filter((d) => isLive(d.status) && d.status !== 'needsYou').length,
    passed,
    failed,
    needsYou: count('needsYou'),
    doneRate: passed + failed > 0 ? passed / (passed + failed) : null,
    medianSeconds: median,
  };
}
