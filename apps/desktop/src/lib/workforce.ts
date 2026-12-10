import { listen } from '@tauri-apps/api/event';
import { useCallback, useEffect, useState } from 'react';

import {
  AGENT_NAMES,
  type AgentEvent,
  type AgentKind,
  api,
  type Bot,
  type Member,
  type MemberState,
  type Presence,
  type Project,
  type TeamMessage,
} from './api';
import { keep, peek } from './cache';
import { native } from './native';

/**
 * The workforce in the UI: bots (identities), the members of a project's team, their live state from the agents'
 * event stream, and their messages. The backend owns all of it; these hooks follow its events.
 */

/** A bot a project may use: its private ones, then the global ones. */
export function botOf(project: Project, bots: Bot[], member: Member): Bot | null {
  return project.team?.bots.find((b) => b.id === member.botId) ?? bots.find((b) => b.id === member.botId) ?? null;
}

/** The agent a member runs on. */
export function runtimeOf(member: Member, bot: Bot | null): AgentKind {
  return member.runtime ?? bot?.runtimes[0] ?? 'claude';
}

export function memberName(project: Project, bots: Bot[], id: string | null | undefined): string {
  if (!id) return 'Nobody';
  if (id === 'hermes') return 'Hermes';
  if (id === 'you') return 'You';
  const member = project.team?.members.find((m) => m.id === id);
  return (member && botOf(project, bots, member)?.name) ?? 'An agent';
}

/** Who a message goes to, in words. */
export function recipientName(project: Project, bots: Bot[], to: string): string {
  if (to === 'team') return 'the team';
  if (to === 'hermes') return 'Hermes';
  if (to === 'you') return 'you';
  if (to.startsWith('member:')) return memberName(project, bots, to.slice('member:'.length));
  if (to.startsWith('bot:')) {
    const id = to.slice('bot:'.length);
    return [...(project.team?.bots ?? []), ...bots].find((b) => b.id === id)?.name ?? 'a bot';
  }
  return to;
}

export const PRESENCE_LABEL: Record<Presence | 'disabled', string> = {
  working: 'Working',
  waiting: 'Waiting for you',
  blocked: 'Blocked',
  idle: 'Idle',
  offline: 'Offline',
  disabled: 'Off here',
};

/** The dot's colour: tokens only. */
export const PRESENCE_DOT: Record<Presence | 'disabled', string> = {
  working: 'bg-accent',
  waiting: 'bg-warning',
  blocked: 'bg-danger',
  idle: 'bg-faint',
  offline: 'bg-border-strong',
  disabled: 'bg-border-strong',
};

/** What an event says, after the member's name. */
export function describeEvent(event: AgentEvent): string {
  const detail = event.detail ? ` ${event.detail}` : '';
  switch (event.kind) {
    case 'started':
      return `started${event.runtime ? ` on ${AGENT_NAMES[event.runtime]}` : ''}`;
    case 'ended':
      return 'stopped';
    case 'prompt':
      return `was asked:${detail}`;
    case 'reading':
      return `is reading${detail}`;
    case 'editing':
      return `is editing${detail}`;
    case 'searching':
      return `is searching${detail}`;
    case 'researching':
      return `is looking up${detail}`;
    case 'testing':
      return `is running tests:${detail}`;
    case 'deploying':
      return `is shipping:${detail}`;
    case 'running':
      return `runs${detail}`;
    case 'delegating':
      return `started a sub-agent:${detail}`;
    case 'tool':
      return `uses${detail}`;
    case 'waiting':
      return `waits for you:${detail}`;
    case 'idle':
      return 'finished its turn';
    case 'claimed':
      return `took${detail}`;
    case 'assigned':
      return 'got a task';
    case 'completed':
      return 'completed a task';
    case 'blocked':
      return `is blocked:${detail}`;
    case 'reviewRequested':
      return 'asked for a review';
    case 'handoff':
      return 'handed a task over';
    case 'delegated':
      return 'delegated a task';
    case 'result':
      return `reported:${detail}`;
    case 'message':
      return `wrote:${detail}`;
    default:
      return `${event.kind}${detail}`;
  }
}

/** The state of each member, by id, from the events: the same rules as the backend's `events::states`. */
export function deriveStates(events: AgentEvent[], now = Date.now()): Record<string, MemberState> {
  const out: Record<string, MemberState> = {};
  const open = new Map<string, number>();
  for (const event of events) {
    if (!event.memberId) continue;
    const state = (out[event.memberId] ??= { state: 'offline', last: null, running: 0 });
    const key = `${event.memberId}\u0000${event.cwd ?? ''}`;
    if (event.kind === 'started') open.set(key, (open.get(key) ?? 0) + 1);
    if (event.kind === 'ended') open.set(key, Math.max(0, (open.get(key) ?? 0) - 1));
    const keepsState = ['message', 'assigned', 'delegated', 'handoff', 'reviewRequested'].includes(event.kind);
    state.state = presenceAfter(event.kind, state.state, keepsState);
    state.last = event;
  }
  for (const [key, n] of open) {
    const member = key.split('\u0000')[0] ?? '';
    const state = out[member];
    if (state) state.running += n;
  }
  for (const state of Object.values(out)) {
    if (state.state === 'working' && state.last && now - state.last.at > 15 * 60_000) state.state = 'idle';
  }
  return out;
}

/** What a bot is, said wherever bots are listed. */
export const BOTS_ARE =
  'Bots are AVA’s: an identity any agent can run, Claude Code, Codex or another. Hermes can run them too.';

/** Every `useBots` on screen: a bot saved in one view shows at once in the others (the list, a card, the room). */
const botViews = new Set<(bots: Bot[]) => void>();

/** The global bots, kept fresh. */
export function useBots(): { bots: Bot[] | null; reload: () => void; setBots: (bots: Bot[]) => void } {
  const [bots, set] = useState<Bot[] | null>(() => peek('workforce.bots'));
  const setBots = useCallback((next: Bot[]) => {
    keep('workforce.bots', next);
    for (const view of botViews) view(next);
  }, []);
  const reload = useCallback(() => {
    api.listBots().then(setBots, () => set([]));
  }, [setBots]);
  useEffect(() => {
    botViews.add(set);
    reload();
    const stop = native ? listen('workforce-changed', reload) : null;
    return () => {
      botViews.delete(set);
      void stop?.then((f) => f());
    };
  }, [reload]);
  return { bots, reload, setBots };
}

/** The bot a session's member runs as in `project`, for its mark: null for a plain agent. */
export function useMemberBot(project: Project | null | undefined): (memberId: string | null | undefined) => Bot | null {
  const { bots } = useBots();
  return useCallback(
    (memberId: string | null | undefined) => {
      const member = memberId && project ? project.team?.members.find((m) => m.id === memberId) : undefined;
      return member && project ? botOf(project, bots ?? [], member) : null;
    },
    [project, bots],
  );
}

/** Every member's live state, following the event stream. */
export function useMemberStates(pollMs = 60_000): Record<string, MemberState> {
  const [states, setStates] = useState<Record<string, MemberState>>(() => peek('workforce.states') ?? {});
  useEffect(() => {
    let live = true;
    const load = () =>
      api.memberStates().then(
        (s) => live && setStates(keep('workforce.states', s)),
        () => {},
      );
    load();
    // States age (working turns idle): read again now and then, and on every event.
    const timer = window.setInterval(load, pollMs);
    const stop = native ? listen('agent-event', load) : null;
    return () => {
      live = false;
      window.clearInterval(timer);
      void stop?.then((f) => f());
    };
  }, [pollMs]);
  return states;
}

/** The last events, of a project or a member, newest first. */
export function useAgentEvents(projectId: string | null, memberId: string | null = null, limit = 100): AgentEvent[] {
  const [events, setEvents] = useState<AgentEvent[]>([]);
  useEffect(() => {
    let live = true;
    api.agentEvents(projectId, memberId, limit).then(
      (list) => live && setEvents([...list].reverse()),
      () => {},
    );
    const stop = native
      ? listen<AgentEvent>('agent-event', (e) => {
          const event = e.payload;
          if (projectId && event.projectId !== projectId) return;
          if (memberId && event.memberId !== memberId) return;
          setEvents((old) => [event, ...old].slice(0, limit));
        })
      : null;
    return () => {
      live = false;
      void stop?.then((f) => f());
    };
  }, [projectId, memberId, limit]);
  return events;
}

/** A project's messages, oldest first, following new ones. */
export function useMessages(projectId: string): {
  messages: TeamMessage[] | null;
  setMessages: (messages: TeamMessage[]) => void;
} {
  const [messages, setMessages] = useState<TeamMessage[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      api.projectMessages(projectId).then(
        (list) => live && setMessages(list),
        () => live && setMessages([]),
      );
    load();
    const stop = native
      ? listen<TeamMessage>('message-posted', (e) => {
          if (e.payload.projectId === projectId) load();
        })
      : null;
    return () => {
      live = false;
      void stop?.then((f) => f());
    };
  }, [projectId]);
  return { messages, setMessages };
}

function presenceAfter(kind: AgentEvent['kind'], now: Presence, keepsState: boolean): Presence {
  if (kind === 'ended') return 'offline';
  if (kind === 'blocked') return 'blocked';
  if (kind === 'waiting') return 'waiting';
  if (['idle', 'completed', 'result'].includes(kind)) return 'idle';
  return keepsState ? now : 'working';
}
