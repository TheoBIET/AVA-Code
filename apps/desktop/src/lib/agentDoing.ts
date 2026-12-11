import type { AgentEvent } from './api';
import { baseName } from './format';

/** An event this recent tells what the agent does now; older, it is history. */
export const RECENT_EVENT = 15 * 60_000;
/** The event kinds that ask something of the user. */
export const WAIT_EVENTS = ['waiting', 'blocked'];
/** The event kinds that end a turn. */
export const END_EVENTS = ['idle', 'ended', 'completed', 'result'];

/** What an agent does, as a line: a verb, then what it acts on (code when it is a file or a command). */
export type Doing = { verb: string; object: string | null; code: boolean };

const VERBS: Record<string, string> = {
  editing: 'Editing',
  writing: 'Writing',
  reading: 'Reading',
  testing: 'Running',
  running: 'Running',
  researching: 'Researching',
  claimed: 'Took on',
  planning: 'Planning',
  reviewing: 'Reviewing',
};

/** How Claude Code's SessionStart hook says a session began, in words. */
const STARTS: Record<string, string> = {
  startup: 'Just started',
  resume: 'Picked its conversation up again',
  clear: 'Started afresh',
  compact: 'Compacted its context',
};

/** The agent's last event, said as what it is doing. */
export function doingOf(event: AgentEvent): Doing {
  const detail = event.detail?.trim() || null;
  // A start says how it began (the hook's source), or the bot it runs as (AVA's own launch).
  if (event.kind === 'started') {
    if (!detail) return { verb: 'Just started', object: null, code: false };
    const said = STARTS[detail];
    return said ? { verb: said, object: null, code: false } : { verb: 'Started as', object: detail, code: false };
  }
  const verb = VERBS[event.kind] ?? event.kind.charAt(0).toUpperCase() + event.kind.slice(1);
  if (!detail) return { verb, object: null, code: false };
  const file = /^[\w@./-]+\.\w+$/.test(detail) && detail.includes('/');
  if (file) return { verb, object: baseName(detail), code: true };
  const command = event.kind === 'testing' || event.kind === 'running';
  return { verb, object: detail, code: command };
}

/** The newest event of the agent working in `folder`, if it is recent: events come newest first. */
export function lastEventIn(events: AgentEvent[], folder: string, now = Date.now()): AgentEvent | null {
  const event = events.find((e) => e.cwd !== null && (e.cwd === folder || e.cwd.startsWith(`${folder}/`)));
  return event && now - event.at < RECENT_EVENT ? event : null;
}
