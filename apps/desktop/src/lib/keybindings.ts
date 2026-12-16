import { useSyncExternalStore } from 'react';

import { type KeybindingsFile, api } from './api';
import { type CommandId, applyKeybindings, defaultKeysOf, resolveCommandId } from './commands';
// VS Code's command ids, accepted in keybindings.json.
import './vscodeKeymap';

let file: KeybindingsFile | null = null;
let problems: string[] = [];
let version = 0;
const listeners = new Set<() => void>();

/** What keybindings.json says that AVA could not use, for Settings. */
export function keybindingProblems(): string[] {
  return problems;
}

function adopt(next: KeybindingsFile) {
  file = next;
  problems = [...(next.error ? [next.error] : []), ...applyKeybindings(next.entries)];
  for (const problem of problems) console.warn(`keybindings.json: ${problem}`);
  version += 1;
  for (const listener of listeners) listener();
}

/** Reads keybindings.json again when it changed, and applies it over the default shortcuts. */
export async function loadKeybindings() {
  try {
    const next = await api.keybindingsFile();
    if (file && next.modified === file.modified && next.error === file.error) return;
    adopt(next);
  } catch {
    // Keeps the shortcuts in use.
  }
}

/** A number that changes each time the shortcuts do: Settings re-reads the table then. */
export function useKeybindingsVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => version,
  );
}

export function keybindingsPath(): string | null {
  return file?.path ?? null;
}

/** keybindings.json's entries, as last read. */
export function keybindingEntries(): unknown[] {
  return file?.entries ?? [];
}

/** Writes keybindings.json and applies it. */
export async function saveKeybindings(entries: unknown[]): Promise<void> {
  adopt(await api.saveKeybindings(entries));
}

type Entry = { key?: unknown; command?: unknown; when?: unknown };

const isEntry = (e: unknown): e is Entry => typeof e === 'object' && e !== null;

/** The entry's command, AVA's id, and whether it takes a key away. */
function commandOf(entry: unknown): { id: CommandId | null; remove: boolean } {
  if (!isEntry(entry) || typeof entry.command !== 'string') return { id: null, remove: false };
  const remove = entry.command.startsWith('-');
  return { id: resolveCommandId(remove ? entry.command.slice(1) : entry.command), remove };
}

/**
 * Gives a command a new key in place of `replacing` (its key shown in Settings), as VS Code's "Change keybinding"
 * does: a default key is taken away with `-command`, a key the file gave is replaced in place.
 */
export function withKey(
  entries: unknown[],
  id: CommandId,
  key: string,
  replacing: string | null,
  when?: string,
): unknown[] {
  const own = (e: unknown) => {
    const c = commandOf(e);
    return c.id === id && !c.remove && isEntry(e) && e.key === replacing;
  };
  if (replacing && entries.some(own)) return entries.map((e) => (own(e) && isEntry(e) ? { ...e, key } : e));
  const out = [...entries];
  if (replacing && defaultKeysOf(id).includes(replacing)) out.push({ key: replacing, command: `-${id}` });
  // The command's default `when` comes along: an editor command stays one.
  out.push(when ? { key, command: id, when } : { key, command: id });
  return out;
}

/** Takes one key from a command: the file's entry for it goes, a default key is taken away with `-command`. */
export function withoutKey(entries: unknown[], id: CommandId, key: string): unknown[] {
  const own = (e: unknown) => {
    const c = commandOf(e);
    return c.id === id && !c.remove && isEntry(e) && e.key === key;
  };
  const out = entries.filter((e) => !own(e));
  if (defaultKeysOf(id).includes(key)) out.push({ key, command: `-${id}` });
  return out;
}

/** Back to the command's default keys: every entry of the file about it goes. */
export function withDefaults(entries: unknown[], id: CommandId): unknown[] {
  return entries.filter((e) => commandOf(e).id !== id);
}

/** Whether keybindings.json changes a command's keys. */
export function changedByUser(entries: unknown[], id: CommandId): boolean {
  return entries.some((e) => commandOf(e).id === id);
}
