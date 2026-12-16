import type { Delegation, Session, SessionOrigin } from './api';
import type { Nested } from './delegationItems';

/*
 * The sidebar's sessions list, in order: the sessions with an agent at work or waiting for the user first, then the
 * recent ones, the idle and merged ones folded into "Inactive". Who started each (the user, or AVA for an agent) lets
 * the list show the user's, the agents' or all. Pure, so the tests run it without the UI.
 */

/** Which sessions the list shows: the ones the user started, the ones AVA started for an agent, or all. */
export type SessionFilter = 'mine' | 'agents' | 'all';

export const SESSION_FILTERS: { id: SessionFilter; label: string; title: string }[] = [
  { id: 'mine', label: 'Mine', title: 'The sessions you started' },
  {
    id: 'agents',
    label: 'Agents’',
    title: 'The sessions AVA started for agents: delegations, team members, runs, CI fixes',
  },
  { id: 'all', label: 'All', title: 'Every session' },
];

/** Who started a session, in words, for its tooltip and its mark. */
export const ORIGIN_WORDS: Record<SessionOrigin, string> = {
  user: 'Started by you',
  member: 'Started for a team member',
  delegation: 'Started by an agent’s delegation',
  run: 'Started by a headless run',
  ci: 'Started to fix a failing CI',
};

/** No agent and no change on disk or in git for this long: the session is idle and folds away. */
export const IDLE_MS = 24 * 60 * 60_000;

/**
 * Who started a session. Recorded since AVA kept it; before, a delegation's child or a member's session still tells
 * itself apart, and anything else counts as the user's.
 */
export function originOf(session: Session, delegation: Delegation | null = null): SessionOrigin {
  const recorded = session.origin ?? 'user';
  if (recorded !== 'user') return recorded;
  if (delegation) return 'delegation';
  return session.memberId ? 'member' : 'user';
}

/** When anything last happened in it: made, a commit, a file changed. */
export function lastChange(session: Session): number {
  return Math.max(session.createdAt ?? 0, session.lastCommit?.time ?? 0, session.touchedAt ?? 0);
}

/** A row of the list: a session and the delegation that made it, nested `depth` deep under its lead. */
export type Row = Nested['rows'][number];

/** A session on its own with the children nested under it: they move, fold and filter together. */
export type Block = { lead: Session; rows: Row[] };

/** The list's rows cut into blocks, each starting at a session on its own. */
export function blocksOf(rows: Row[]): Block[] {
  const blocks: Block[] = [];
  for (const row of rows) {
    const last = blocks[blocks.length - 1];
    if (row.depth === 0 || !last) blocks.push({ lead: row.session, rows: [row] });
    else last.rows.push(row);
  }
  return blocks;
}

/** What the list needs to know of a session beyond its record. */
export type Look = {
  /** An agent works in it or waits for the user (a terminal, a chat, an event, a live delegation). */
  active: (row: Row) => boolean;
  /** The session open in the sidebar: it never folds away. */
  selected: string | null;
  now: number;
};

/** A block's place in the list. */
export type Tier = 'active' | 'recent' | 'inactive';

export function tierOf(rows: Row[], look: Look): Tier {
  if (rows.some(look.active)) return 'active';
  if (rows.some((r) => r.session.path === look.selected)) return 'recent';
  const asleep = rows.every((r) => r.session.state === 'merged' || look.now - lastChange(r.session) > IDLE_MS);
  return asleep ? 'inactive' : 'recent';
}

/** Whether a block shows under `filter`: the user's by its lead, the agents' when any of its sessions is theirs. */
export function shows(rows: Row[], filter: SessionFilter): boolean {
  if (filter === 'all') return true;
  const [lead] = rows;
  if (filter === 'mine') return !!lead && originOf(lead.session, lead.delegation) === 'user';
  return rows.some((r) => originOf(r.session, r.delegation) !== 'user');
}

/**
 * The blocks `filter` shows (and the open one) in their tiers: the active ones newest first (by when they were made, so they hold still while their
 * agents work), then the recent ones and the inactive ones by their last change, newest first.
 */
export function arrange<T extends { rows: Row[] }>(blocks: T[], look: Look, filter: SessionFilter): Record<Tier, T[]> {
  const out: Record<Tier, T[]> = { active: [], recent: [], inactive: [] };
  for (const block of blocks) {
    // The open session shows whatever the filter.
    const open = block.rows.some((r) => r.session.path === look.selected);
    if (open || shows(block.rows, filter)) out[tierOf(block.rows, look)].push(block);
  }
  const made = (b: T) => Math.max(...b.rows.map((r) => r.session.createdAt ?? 0));
  const changed = (b: T) => Math.max(...b.rows.map((r) => lastChange(r.session)));
  out.active.sort((a, b) => made(b) - made(a));
  out.recent.sort((a, b) => changed(b) - changed(a));
  out.inactive.sort((a, b) => changed(b) - changed(a));
  return out;
}

/** How many sessions each filter shows. */
export function filterCounts(rows: Row[]): Record<SessionFilter, number> {
  const agents = rows.filter((r) => originOf(r.session, r.delegation) !== 'user').length;
  return { mine: rows.length - agents, agents, all: rows.length };
}

/** A filter read back from storage; anything else is all of them. */
export function parseFilter(value: string | null): SessionFilter {
  return value === 'mine' || value === 'agents' ? value : 'all';
}
