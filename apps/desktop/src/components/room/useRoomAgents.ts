import { listen } from '@tauri-apps/api/event';
import { useEffect, useMemo, useState } from 'react';

import { GOAL_CHANGED } from '@/lib/agentInput';
import { type AgentEvent, type AgentKind, api, type Bot, type Presence, type Project, type Session } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { foregroundInterval } from '@/lib/interval';
import { native } from '@/lib/native';
import { type Room, roomFor } from '@/lib/room';
import { useSessionStates } from '@/lib/sessionActivity';
import { botOf, useBots, useMemberStates } from '@/lib/workforce';

/** Someone in the room: an enabled member of the team, or a session with an agent and no member. */
export type RoomAgent = {
  key: string;
  name: string;
  /** A member's bot: its face and role in the room's card. */
  bot: Bot | null;
  /** Its role, or the session's branch. */
  role: string;
  /** For its AVA: `member:<id>` or `session:<path>`, as the lists use. */
  avaKey: string;
  memberId: string | null;
  /** The session it works in: a member's newest live one, if it has one. */
  sessionPath: string | null;
  runtime: AgentKind | null;
  presence: Presence;
  last: AgentEvent | null;
  room: Room;
};

/** A session's agent counts as working for this long after its last event. */
export const RECENT = 15 * 60_000;
export const NOT_WORKING = ['idle', 'ended', 'completed', 'result'];

/** The project's recent events, newest first: followed live in the app, read again every 4 s in the browser. */
export function useProjectEvents(projectId: string): AgentEvent[] {
  const [events, setEvents] = useState<AgentEvent[]>([]);
  useEffect(() => {
    let live = true;
    const load = () =>
      api.agentEvents(projectId, null, 200).then(
        (list) => live && setEvents([...list].reverse()),
        () => {},
      );
    load();
    const timer = native ? null : window.setInterval(load, 4000);
    const stop = native ? listen('agent-event', load) : null;
    return () => {
      live = false;
      if (timer !== null) window.clearInterval(timer);
      void stop?.then((f) => f());
    };
  }, [projectId]);
  return events;
}

export function useSessionsWithAgent(projectId: string): Session[] {
  const [sessions, setSessions] = useState<Session[]>(
    () => peek<{ sessions: Session[] }>(`sessions:${projectId}`)?.sessions ?? [],
  );
  useEffect(() => {
    let live = true;
    const load = () =>
      api.projectSessions(projectId).then(
        (data) => live && setSessions(keep(`sessions:${projectId}`, data).sessions),
        () => {},
      );
    void load();
    const stop = foregroundInterval(() => void load(), 30_000);
    // A goal set or moved on: its chip shows it at once.
    const changed = () => void load();
    window.addEventListener(GOAL_CHANGED, changed);
    return () => {
      live = false;
      stop();
      window.removeEventListener(GOAL_CHANGED, changed);
    };
  }, [projectId]);
  return sessions;
}

/**
 * The agents of a project and where each one is. Members' presence comes from their events; a session without a
 * member is working while its agent produced an event lately or its terminal prints. Codex reports only the end of a
 * turn, so a Codex agent is at its desk or in the dormitory.
 */
export function useRoomAgents(project: Project): { agents: RoomAgent[]; events: AgentEvent[] } {
  const { bots } = useBots();
  const states = useMemberStates(native ? 60_000 : 4000);
  const events = useProjectEvents(project.id);
  const sessions = useSessionsWithAgent(project.id);
  const terminals = useSessionStates();
  const members = project.team?.members;

  const agents = useMemo(() => {
    const out: RoomAgent[] = [];
    for (const member of (members ?? []).filter((m) => m.enabled)) {
      const bot = botOf(project, bots ?? [], member);
      const state = states[member.id];
      const presence = state?.state ?? 'offline';
      const runtime = member.runtime ?? bot?.runtimes[0] ?? null;
      const kind = runtime === 'codex' ? null : (state?.last?.kind ?? null);
      const own = sessions
        .filter((s) => s.memberId === member.id && s.state !== 'merged' && !s.missing)
        .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0];
      out.push({
        key: `member:${member.id}`,
        name: bot?.name ?? 'Missing bot',
        bot,
        role: bot?.role ?? '',
        avaKey: `member:${member.id}`,
        memberId: member.id,
        sessionPath: own?.path ?? null,
        runtime,
        presence,
        last: state?.last ?? null,
        room: roomFor(presence, kind),
      });
    }
    const now = Date.now();
    for (const session of sessions) {
      if (!session.agent || session.memberId || session.state === 'merged') continue;
      const last = events.find((e) => e.cwd === session.path) ?? null;
      const recent = last !== null && now - last.at < RECENT && !NOT_WORKING.includes(last.kind);
      const presence: Presence = recent || terminals.get(session.path)?.working ? 'working' : 'idle';
      out.push({
        key: `session:${session.path}`,
        name: session.name,
        bot: null,
        role: session.branch ?? '',
        avaKey: `session:${session.path}`,
        memberId: null,
        sessionPath: session.path,
        runtime: session.agent,
        presence,
        last,
        room: roomFor(presence, session.agent === 'codex' ? null : (last?.kind ?? null)),
      });
    }
    return out;
  }, [project, bots, members, states, events, sessions, terminals]);

  return { agents, events };
}
