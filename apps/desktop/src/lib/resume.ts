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
  { id: 'ask', label: 'Ask me', detail: 'A list of the agents that were cut off, to resume or not.' },
  { id: 'always', label: 'Resume on their own', detail: 'Each agent starts again in its session as AVA opens.' },
  { id: 'never', label: 'Leave them', detail: 'Nothing restarts; their conversations stay in their history.' },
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
};

export type CutOff = LiveAgent & { projectId: string };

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
  const crashed = localStorage.getItem(CLEAN) !== '1';
  const stopped = Number(localStorage.getItem(STOPPED) ?? 0);
  localStorage.removeItem(CLEAN);
  // A clean quit is written as the window goes; a crash never writes it.
  window.addEventListener('beforeunload', () => localStorage.setItem(CLEAN, '1'));
  // When AVA was last alive, for the prompt.
  window.setInterval(() => localStorage.setItem(STOPPED, String(Date.now())), 15_000);
  return { found, crashed, stopped };
})();

let pending: CutOff[] = atLaunch.found;

/** The agents cut off when AVA last stopped, until they are resumed or dismissed. */
export function cutOff(): { agents: CutOff[]; crashed: boolean; stopped: number } {
  return { agents: pending, crashed: atLaunch.crashed, stopped: atLaunch.stopped };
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

export function queueResume(agents: CutOff[]) {
  for (const a of agents) queue.set(a.projectId, [...(queue.get(a.projectId) ?? []), a]);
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
): string {
  const values: Record<string, string> = {
    reason: crashed ? 'unexpectedly' : 'for a restart',
    project,
    session: agent.workspace ? (agent.workspace.split('/').pop() ?? project) : `${project}'s folder`,
    branch: branch ?? 'its branch',
    stopped: stopped
      ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(stopped))
      : 'a moment ago',
  };
  return template.replace(/\{(\w+)\}/g, (all, name: string) => values[name] ?? all).trim();
}

/** The agent's arguments to continue its last conversation in the folder, with the prompt. */
export function resumeArgs(kind: AgentKind, mode: unknown, prompt: string): string[] {
  if (kind === 'claude') return [...agentArgs(kind, mode), '--continue', prompt];
  if (kind === 'codex') return [...agentArgs(kind, mode), 'resume', '--last', prompt];
  return [prompt];
}
