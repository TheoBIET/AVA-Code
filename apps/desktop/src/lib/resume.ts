import type { AgentKind } from './api';
import { agentArgs } from './sessionAgent';

/**
 * Picking the work up after AVA stops. Every agent running in a terminal tab is written down (localStorage, per
 * project) while it runs; at the next launch, the ones still written down were cut off: by a crash, a restart for an
 * update, or quitting with agents at work. AVA offers to start them again in their session, continuing their last
 * conversation, with a resume prompt from settings.json.
 */

export const RESUME_MODE_KEY = 'sessions.resume.mode';
export const RESUME_PROMPT_KEY = 'sessions.resume.prompt';

export type ResumeMode = 'ask' | 'always' | 'never';
export const RESUME_MODES = [
  { id: 'ask', label: 'Ask me', detail: 'AVA lists the agents that were stopped, and you pick which ones resume.' },
  { id: 'always', label: 'Resume automatically', detail: 'Each agent restarts in its session when AVA opens.' },
  { id: 'never', label: "Don't resume", detail: 'Nothing restarts. Their conversations stay in the history.' },
] as const;

export function resumeMode(value: unknown): ResumeMode {
  return value === 'always' || value === 'never' ? value : 'ask';
}

/** Placeholders: {reason} {project} {session} {branch} {stopped}. */
export const DEFAULT_RESUME_PROMPT = `AVA Code stopped {reason} while you were working in {session}, and your terminal closed with it ({stopped}). Anything you had running then (a build, tests, a dev server) is gone.

Before going on:
1. Look at where things stand: \`git status\`, the diff, and the last steps of this conversation.
2. Run again whatever was cut off, and check it passes.
3. Then carry on with the task. If you were waiting for an answer from me, ask the question again.`;

/** One agent at work, as written down. */
export type LiveAgent = {
  agent: AgentKind;
  /** The session's folder; null for the project's own folder. */
  workspace: string | null;
  dir: string | null;
  title: string;
  /** Where to resume it: the session's folder, or the project's. */
  cwd: string;
  /** Its conversation id, when known; never `--continue`, which takes the folder's latest, maybe not this agent's. */
  conversation?: string | null;
  /** When its tab opened (ISO), to find a Codex conversation. */
  started?: string | null;
  /** It was a chat (`chatId` is its transcript), not a terminal. */
  ui?: 'chat';
  chatId?: string;
};

export type CutOff = LiveAgent & {
  projectId: string;
  /** Resumed because its usage limit reset (`lib/limitResume.ts`), not after a stop of AVA: with this prompt, on the
   * account and as the member it ran on. */
  limit?: { prompt: string; account: string | null; member: string | null };
};

const PREFIX = 'ava.agents.live.';

function isLive(value: unknown): value is LiveAgent {
  if (typeof value !== 'object' || value === null) return false;
  if (!('agent' in value) || !('cwd' in value) || !('title' in value)) return false;
  return (
    (value.agent === 'claude' || value.agent === 'codex') &&
    typeof value.cwd === 'string' &&
    typeof value.title === 'string'
  );
}
const CLEAN = 'ava.cleanExit';
const STOPPED = 'ava.lastSeen';
/** The version an update restarted AVA into: a relaunch never fires `beforeunload`. */
const UPDATED = 'ava.updatedTo';

/** Read once, as the app starts, before any project writes its list again. */
const atLaunch = (() => {
  const found: CutOff[] = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    try {
      const list: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        if (isLive(entry)) found.push({ ...entry, projectId: key.slice(PREFIX.length) });
      }
    } catch {
      // A broken entry: forgotten.
    }
  }
  // Read once: each open project writes its own again while it runs. Left in place, a project not opened this time
  // would offer the same agents at every launch, long after they were dismissed.
  for (const projectId of new Set(found.map((a) => a.projectId))) localStorage.removeItem(PREFIX + projectId);
  const updated = localStorage.getItem(UPDATED);
  const crashed = localStorage.getItem(CLEAN) !== '1' && !updated;
  const stopped = Number(localStorage.getItem(STOPPED) ?? 0);
  localStorage.removeItem(CLEAN);
  localStorage.removeItem(UPDATED);
  // A clean quit is written as the window goes; a crash never writes it.
  window.addEventListener('beforeunload', () => localStorage.setItem(CLEAN, '1'));
  // When AVA was last alive, for the prompt.
  window.setInterval(() => localStorage.setItem(STOPPED, String(Date.now())), 15_000);
  return { found, crashed, stopped, updated };
})();

/** Before AVA restarts itself to update: not a crash, and the agents are told why. */
export function markUpdateRestart(version: string) {
  localStorage.setItem(CLEAN, '1');
  localStorage.setItem(UPDATED, version);
}

/** How many agents run in AVA's terminals now, across projects. */
export function liveAgentCount(): number {
  let count = 0;
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    try {
      const list: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      if (Array.isArray(list)) count += list.filter(isLive).length;
    } catch {
      // A broken entry: not counted.
    }
  }
  return count;
}

let pending: CutOff[] = atLaunch.found;

/** The agents cut off when AVA last stopped, until they are resumed or dismissed. */
export function cutOff(): { agents: CutOff[]; crashed: boolean; stopped: number; updated: string | null } {
  return { agents: pending, crashed: atLaunch.crashed, stopped: atLaunch.stopped, updated: atLaunch.updated };
}

export function dismissCutOff() {
  pending = [];
}

/** A project writes down its running agents each time its tabs change. */
export function recordLive(projectId: string, agents: LiveAgent[]) {
  if (agents.length === 0) localStorage.removeItem(PREFIX + projectId);
  else localStorage.setItem(PREFIX + projectId, JSON.stringify(agents));
}

/** Agents to start again, by project: a project takes its own when it opens. */
const queue = new Map<string, CutOff[]>();
const listeners = new Set<() => void>();

/** When each conversation was resumed, since launch: the list shown after a restart and a limit that resets may both
 * name one, and a conversation never runs twice. */
const resumed = new Map<string, number>();

/** A limit's resume just after another of the same conversation is that one: it has not told the backend yet. */
const JUST_RESUMED = 2 * 60_000;

function alreadyResumed(a: CutOff): boolean {
  const at = a.conversation ? resumed.get(a.conversation) : undefined;
  return at !== undefined && (!a.limit || Date.now() - at < JUST_RESUMED);
}

export function queueResume(agents: CutOff[]) {
  for (const a of agents) {
    if (alreadyResumed(a)) continue;
    if (a.conversation) resumed.set(a.conversation, Date.now());
    queue.set(a.projectId, [...(queue.get(a.projectId) ?? []), a]);
  }
  pending = pending.filter((p) => !agents.includes(p));
  for (const listener of listeners) listener();
}

export function takeQueued(projectId: string): CutOff[] {
  const list = queue.get(projectId) ?? [];
  queue.delete(projectId);
  return list;
}

export function onQueued(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The resume prompt for one agent, from the template. */
export function resumePrompt(
  template: string,
  agent: CutOff,
  project: string,
  branch: string | null,
  crashed: boolean,
  stopped: number,
  updated: string | null = null,
): string {
  let reason = crashed ? 'unexpectedly' : 'for a restart';
  if (updated) reason = `to update to ${updated}`;
  const values: Record<string, string> = {
    reason,
    project,
    session: agent.workspace ? (agent.workspace.split('/').pop() ?? project) : `${project}'s folder`,
    branch: branch ?? 'its branch',
    stopped: stopped
      ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(stopped))
      : 'a moment ago',
  };
  return template.replace(/\{(\w+)\}/g, (all, name: string) => values[name] ?? all).trim();
}

/** Whether AVA knows which conversation to resume; otherwise the agent starts a new one. */
export const knowsConversation = (agent: LiveAgent) => Boolean(agent.conversation ?? agent.started);

/** Launching Claude Code with an id of AVA's own, so a crash resumes this conversation and no other. */
export function claudeLaunch(args: string[]): { args: string[]; conversation: string } {
  const conversation = crypto.randomUUID();
  return { args: [...args, '--session-id', conversation], conversation };
}

/**
 * The agent's arguments to resume its own conversation, by id, with the prompt; with no id, a new conversation.
 * Never the folder's latest (`--continue`, `resume --last`): another agent may have worked there since.
 */
export function resumeArgs(
  kind: AgentKind,
  mode: unknown,
  prompt: string,
  conversation: string | null,
): { args: string[]; conversation: string | null } {
  const base = agentArgs(kind, mode);
  // An empty prompt is left out: the agent just picks the conversation up.
  const say = prompt ? [prompt] : [];
  if (kind === 'claude') {
    if (conversation) return { args: [...base, '--resume', conversation, ...say], conversation };
    const fresh = claudeLaunch(base);
    return { args: [...fresh.args, ...say], conversation: fresh.conversation };
  }
  if (kind === 'codex') {
    return { args: conversation ? [...base, 'resume', conversation, ...say] : [...base, ...say], conversation };
  }
  return { args: say, conversation: null };
}
