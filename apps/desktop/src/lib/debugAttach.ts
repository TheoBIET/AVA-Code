import { useSyncExternalStore } from 'react';

import type { DebugConfig, DebugProcess } from './api';

/**
 * Picking the process an attach configuration asks for (`${command:pickProcess}` and each extension's own spelling of
 * it): `startDebugging` waits for the pick, `components/ProcessPicker.tsx` shows the list.
 */
export type PickRequest = {
  projectId: string;
  /** The configuration it is for, by name. */
  name: string;
  /** Only Node processes: js-debug attaches to nothing else. */
  node: boolean;
  resolve: (pid: number | null) => void;
};

const PICK = /\$\{command:[^}]*pick[^}]*process[^}]*\}/i;

let asked: PickRequest | null = null;
const listeners = new Set<() => void>();

function change(next: PickRequest | null) {
  asked = next;
  for (const listener of listeners) listener();
}

export function usePickRequest(): PickRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => asked,
  );
}

/** Answers the pick waited for: a process, or null to give up. */
export function answerPick(pid: number | null) {
  const request = asked;
  change(null);
  request?.resolve(pid);
}

/** Every string of a configuration through `fill`, its shape kept. */
function mapStrings(value: unknown, fill: (text: string) => string): unknown {
  if (typeof value === 'string') return fill(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fill));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fill)]));
  return value;
}

export const asksForProcess = (config: DebugConfig) => PICK.test(JSON.stringify(config.config));

/** The configuration with the process picked, asked for when it wants one; null when the user gave up. */
export async function withProcess(projectId: string, config: DebugConfig): Promise<DebugConfig | null> {
  if (!asksForProcess(config)) return config;
  // One list at a time: an older question is given up.
  answerPick(null);
  const pid = await new Promise<number | null>((resolve) => {
    change({ projectId, name: config.name, node: config.adapter === 'node', resolve });
  });
  if (pid === null) return null;
  const filled = Object.fromEntries(
    Object.entries(config.config).map(([k, v]) => [k, mapStrings(v, (text) => text.replace(PICK, String(pid)))]),
  );
  return { ...config, config: filled };
}

/** The processes every word typed is in (the name, the command line or the id), the first hundred. */
export function matchingProcesses(processes: DebugProcess[], query: string): DebugProcess[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return processes
    .filter((p) => {
      const text = `${p.pid} ${p.name} ${p.command}`.toLowerCase();
      return words.every((w) => text.includes(w));
    })
    .slice(0, 100);
}
