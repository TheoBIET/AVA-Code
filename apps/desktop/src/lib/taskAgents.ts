import {
  AGENT_NAMES,
  type AgentEvent,
  type AgentKind,
  type AgentProcess,
  type Bot,
  type MemberState,
  type Project,
  type Session,
  type Task,
} from './api';
import type { SessionState } from './sessionActivity';
import { categoryOf, isDone, reviewColumn, startColumn, subTasks } from './tasks';
import { botOf, runtimeOf } from './workforce';

/**
 * Working now, waiting for the user (a question, a permission, a blocker), done with its turn, or stopped: its session
 * ended while its task is still in progress, without saying it was done.
 */
export type TaskAgentStatus = 'working' | 'waiting' | 'done' | 'stopped';

/** An agent on a task, as the board's cards show it. */
export type TaskAgent = {
  key: string;
  taskId: string;
  name: string;
  kind: AgentKind | null;
  /** The bot it runs as, whose face it shows; null for a plain agent. */
  bot: Bot | null;
  /** The model, or what else tells it apart (its branch). */
  detail: string | null;
  status: TaskAgentStatus;
  /** When it started, in milliseconds. */
  since: number | null;
  /** Where it works: a session's folder, or null for the project's own. */
  path: string | null;
};

/** An event this recent, of a kind that is not an end, means the agent works. */
const RECENT = 15 * 60_000;
const ENDS = ['idle', 'ended', 'completed', 'result'];
const WAITS = ['waiting', 'blocked'];
/** A finished member still shows on its task for this long. */
const FINISHED = 12 * 60 * 60_000;
/** An agent process above this share of one core is busy, whatever its terminal says. */
const BUSY_CPU = 5;

const inside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/**
 * Who works on which task: the sessions made for a task (their agent's process, terminal and events), and the team's
 * members, on the task their current run claimed or, failing that, the one active task they are assigned. Newest
 * events first in `events`.
 */
export function taskAgents({
  project,
  bots,
  sessions,
  events,
  states,
  terminals,
  processes,
  runtime = null,
  now = Date.now(),
}: {
  project: Project;
  bots: Bot[];
  sessions: Session[];
  events: AgentEvent[];
  states: Record<string, MemberState>;
  terminals: ReadonlyMap<string, SessionState>;
  processes: AgentProcess[];
  /** The project's (else the user's) default runtime, for members without one of their own. */
  runtime?: AgentKind | null;
  now?: number;
}): Map<string, TaskAgent[]> {
  const out = new Map<string, TaskAgent[]>();
  const add = (agent: TaskAgent) => out.set(agent.taskId, [...(out.get(agent.taskId) ?? []), agent]);
  const members = (project.team?.members ?? []).filter((m) => m.enabled);
  const tasks = new Set(project.tasks.map((t) => t.id));
  const covered = new Set<string>();

  for (const session of sessions) {
    if (!session.taskId || !tasks.has(session.taskId) || session.missing || session.state === 'stale') continue;
    const member = members.find((m) => m.id === session.memberId) ?? null;
    if (!session.agent && !member) continue;
    const bot = member ? botOf(project, bots, member) : null;
    const process = processes.find((p) => p.cwd !== null && inside(p.cwd, session.path));
    const last = events.find((e) => e.cwd !== null && inside(e.cwd, session.path)) ?? null;
    const recent = last !== null && now - last.at < RECENT;
    const presence = member ? states[member.id]?.state : undefined;
    let status: TaskAgentStatus = 'done';
    if (session.state !== 'merged') {
      if (presence === 'waiting' || presence === 'blocked' || (recent && WAITS.includes(last.kind))) status = 'waiting';
      else if (
        presence === 'working' ||
        terminals.get(session.path)?.working ||
        (recent && !ENDS.includes(last.kind)) ||
        (process?.load.cpu ?? 0) >= BUSY_CPU
      )
        status = 'working';
    }
    const task = project.tasks.find((t) => t.id === session.taskId);
    if (status === 'done' && member && task?.status === startColumn(project) && last?.kind === 'ended' && !process)
      status = 'stopped';
    const kind = session.agent ?? (member ? runtimeOf(member, bot, runtime) : (process?.kind ?? null));
    if (member) covered.add(`${member.id}|${session.taskId}`);
    add({
      key: `session:${session.path}`,
      taskId: session.taskId,
      name: bot?.name ?? (kind ? AGENT_NAMES[kind] : session.name),
      kind,
      bot,
      detail: member?.model ?? session.branch,
      status,
      since: process ? now - process.elapsed * 1000 : session.createdAt,
      path: session.path,
    });
  }

  for (const member of members) {
    const state = states[member.id];
    if (!state?.last) continue;
    // The member's current run, newest first, back to its start.
    const run: AgentEvent[] = [];
    for (const event of events) {
      if (event.memberId !== member.id) continue;
      run.push(event);
      if (event.kind === 'started') break;
    }
    const lastAt = run[0]?.at ?? state.last.at;
    const live = state.state === 'working' || state.state === 'waiting' || state.state === 'blocked';
    if (!live && now - lastAt > FINISHED) continue;
    let taskId = run.find((e) => e.taskId && tasks.has(e.taskId))?.taskId ?? null;
    if (!taskId && live) {
      const mine = project.tasks.filter(
        (t) => !t.archived && !isDone(project, t.status) && t.assignees?.includes(member.id),
      );
      // Being worked on: started, or just sent to review.
      const active = mine.filter(
        (t) => categoryOf(project, t.status) === 'started' || t.status === reviewColumn(project),
      );
      if (active.length === 1) taskId = active[0]?.id ?? null;
      else if (mine.length === 1) taskId = mine[0]?.id ?? null;
    }
    if (!taskId || covered.has(`${member.id}|${taskId}`)) continue;
    const bot = botOf(project, bots, member);
    let status: TaskAgentStatus = 'done';
    if (state.state === 'working') status = 'working';
    else if (state.state === 'waiting' || state.state === 'blocked') status = 'waiting';
    else if (run[0]?.kind === 'ended' && project.tasks.find((t) => t.id === taskId)?.status === startColumn(project))
      status = 'stopped';
    const cwd = run[0]?.cwd ?? null;
    add({
      key: `member:${member.id}`,
      taskId,
      name: bot?.name ?? 'An agent',
      kind: runtimeOf(member, bot, runtime),
      bot,
      detail: member.model,
      status,
      since: run.at(-1)?.at ?? lastAt,
      path: cwd && cwd !== project.path ? cwd : null,
    });
  }
  return out;
}

const RANK: Record<TaskAgentStatus, number> = { waiting: 0, stopped: 1, working: 2, done: 3 };

/** The agents on a task and on its sub-tasks, the ones that need the user first, then the working ones. */
export function agentsOn(agents: Map<string, TaskAgent[]>, tasks: Task[], id: string): TaskAgent[] {
  const found: TaskAgent[] = [];
  const walk = (taskId: string, depth: number) => {
    found.push(...(agents.get(taskId) ?? []));
    if (depth < 4) for (const sub of subTasks(tasks, taskId)) walk(sub.id, depth + 1);
  };
  walk(id, 0);
  return found.sort((a, b) => RANK[a.status] - RANK[b.status] || (b.since ?? 0) - (a.since ?? 0));
}

/** "now", "18m", "22h", "3d": how long since `since`. */
export function elapsedLabel(since: number | null, now = Date.now()): string {
  if (since === null) return '';
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}
