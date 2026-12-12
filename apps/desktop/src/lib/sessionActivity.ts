import { useSyncExternalStore } from 'react';

import type { AgentKind } from './api';

/**
 * What the agents' terminals are doing, per workspace (a session's folder, or the project's own): writing output
 * (working), or done with news the user has not looked at. A chime marks news in a session not on screen
 * (settings: sessions.sound).
 */
export type SessionState = {
  working: boolean;
  news: boolean;
  /** The agent of a chat that asks something (a permission), until it is answered. */
  asking?: AgentKind | null;
  /** When the user last opened or looked at it: an agent's call for attention from before is read. */
  seenAt?: number;
  /** While working: when this stretch of work began, in milliseconds. */
  since?: number;
};

export const SOUND_KEY = 'sessions.sound';

/** Quiet for this long: the agent's turn is over. */
const QUIET = 2500;
/** A burst shorter than this is a redraw, not work. */
const WORK = 3000;

const states = new Map<string, SessionState>();
const bursts = new Map<string, { start: number; timer: number }>();
const listeners = new Set<() => void>();
const finished = new Set<() => void>();
let snapshot = new Map(states);
let soundOn = true;

function changed() {
  snapshot = new Map(states);
  for (const listener of listeners) listener();
}

/** Changes some of a workspace's state, keeping the rest. */
function set(workspace: string, next: Partial<SessionState>) {
  const before = states.get(workspace);
  const state: SessionState = { working: false, news: false, ...before, ...next };
  // A stretch of work keeps the time it began; it ends with it.
  if (!state.working) state.since = undefined;
  else if (before?.working) state.since = before.since ?? state.since;
  if (
    before?.working === state.working &&
    before.news === state.news &&
    before.asking === state.asking &&
    before.seenAt === state.seenAt &&
    before.since === state.since
  )
    return;
  states.set(workspace, state);
  changed();
}

export function setSound(on: boolean) {
  soundOn = on;
}

/** An agent terminal wrote output; `onScreen` tells, when it falls quiet, whether the user is looking at it. */
export function agentOutput(workspace: string, onScreen: () => boolean) {
  const burst = bursts.get(workspace);
  if (burst) window.clearTimeout(burst.timer);
  const start = burst?.start ?? Date.now();
  const timer = window.setTimeout(() => {
    bursts.delete(workspace);
    const worked = Date.now() - QUIET - start >= WORK;
    if (worked) for (const listener of finished) listener();
    const unseen = worked && !(onScreen() && document.hasFocus());
    set(workspace, { working: false, news: unseen || (states.get(workspace)?.news ?? false) });
    if (unseen && soundOn) chime();
  }, QUIET);
  bursts.set(workspace, { start, timer });
  if (Date.now() - start >= WORK)
    set(workspace, { working: true, since: start, news: states.get(workspace)?.news ?? false });
}

/** For the browser preview: an agent at work in `workspace` since `since`, as its output would say. */
export function markWorking(workspace: string, since: number) {
  set(workspace, { working: true, since });
}

/** A chat's agent asks something of the user (a permission), or no longer does: `kind` null. */
export function agentAsking(workspace: string, kind: AgentKind | null) {
  if (!kind && !states.get(workspace)?.asking) return;
  set(workspace, { asking: kind });
}

/** Calls `listener` each time an agent finishes a turn it worked on; returns the way to stop. */
export function onAgentFinished(listener: () => void): () => void {
  finished.add(listener);
  return () => finished.delete(listener);
}

/** The user opens or looks at the session: its news, and what its agents called them for until now, are read. */
export function seen(workspace: string) {
  set(workspace, { news: false, seenAt: Date.now() });
}

/** The agent's process ended. */
export function agentEnded(workspace: string) {
  const burst = bursts.get(workspace);
  if (burst) window.clearTimeout(burst.timer);
  bursts.delete(workspace);
  if (states.delete(workspace)) changed();
}

/** The states now. */
export function sessionStates(): ReadonlyMap<string, SessionState> {
  return snapshot;
}

export function useSessionStates(): ReadonlyMap<string, SessionState> {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, sessionStates);
}

let audio: AudioContext | null = null;

/** Two soft notes, rising: something new, nothing urgent. */
export function chime() {
  try {
    audio ??= new AudioContext();
    const now = audio.currentTime;
    for (const [i, frequency] of [660, 880].entries()) {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      const at = now + i * 0.12;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.08, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.5);
    }
  } catch {
    // No sound: the dot in the sessions list still shows.
  }
}
