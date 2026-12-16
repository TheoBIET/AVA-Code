import { emit, listen } from '@tauri-apps/api/event';
import { useSyncExternalStore } from 'react';

import { api } from './api';
import { native } from './native';
import { notify } from './notify';

/**
 * Pop-out windows: a session (its agents' terminals and chats) or one chat in a window of its own (popout.rs). The
 * window loads this page with `?window=popout&id=<label>` and draws only those panes, attached to the same processes
 * (`terminalAttach`, `chatAttach`); the main window shows "Opened in another window" in their place, and takes them
 * back when the window closes. The main window keeps each window's tabs up to date while it is open
 * (`components/usePopouts.ts`). In a plain browser (`pnpm dev:web`) the window is a browser tab.
 */

export { type PopoutTab, tabsToShow } from './popoutTabs';
import type { PopoutTab } from './popoutTabs';

/** A terminal or chat tab of the main window as a pop-out window would show it; no process: not started, or ended. */
export type ShownTab = PopoutTab;

export type PopoutSpec = {
  label: string;
  title: string;
  projectId: string;
  /** The folder whose terminals and chats the window follows; null for the window of one tab. */
  folder: string | null;
  /** The session's folder; null for the project's own folder or a chat alone. */
  session: string | null;
  branch: string | null;
  /** The agent of the session, for its mark. */
  agent: string | null;
  tabs: PopoutTab[];
};

/** Asks the project's Code tab to pop out a session (by folder) or one of its tabs (`chat:…`, `terminal:…`). */
export const POPOUT_REQUEST = 'ava-popout-request';
export type PopoutRequest = { projectId: string; session?: string | null; tab?: string };

/** Asks for the window; says so when there is nothing to show in it (no agent's terminal or chat open there). */
export function requestPopout(request: PopoutRequest): boolean {
  const event = new CustomEvent<PopoutRequest>(POPOUT_REQUEST, { detail: request, cancelable: true });
  window.dispatchEvent(event);
  if (!event.defaultPrevented) {
    notify.info(
      'Nothing to open in a window',
      'Open an agent or a terminal in this session first: it can then have a window of its own.',
    );
  }
  return event.defaultPrevented;
}

export function isPopoutRequest(value: unknown): value is PopoutRequest {
  return typeof value === 'object' && value !== null && 'projectId' in value;
}

/** A short stable hash, so a session's window keeps its label (and its remembered size and place). */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** The window's label for a session's folder or a terminal's or chat's tab. */
export function popoutLabel(kind: 'session' | 'tab', key: string): string {
  return `popout-${kind}-${hash(key)}`;
}

// What is popped out, by tab: the window it shows in. --------------------------------------------------------------

const popped = new Map<string, string>();
/** The windows open, by label, with what each shows. */
const specs = new Map<string, PopoutSpec>();
const listeners = new Set<() => void>();
let version = 0;

function changed() {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The pop-out window a tab shows in, or null while it shows here. */
export function usePoppedOut(tab: string | null | undefined): string | null {
  useSyncExternalStore(subscribe, () => version);
  return tab ? (popped.get(tab) ?? null) : null;
}

/** Changes each time a window opens or closes, a tab changes window, or a terminal or chat starts its process. */
export function usePopoutChanges(): number {
  return useSyncExternalStore(subscribe, () => version);
}

/** A terminal's or chat's process started: a window that follows its session can show it now. */
export function processStarted() {
  if (specs.size) changed();
}

/** What the project's open windows show. */
export function openPopouts(projectId: string): PopoutSpec[] {
  return [...specs.values()].filter((s) => s.projectId === projectId);
}

/** The labels of the windows open, for the session rows and menus. */
export function poppedLabel(tab: string): string | null {
  return popped.get(tab) ?? null;
}

function forget(label: string) {
  let any = specs.delete(label);
  for (const [tab, at] of popped) {
    if (at === label) {
      popped.delete(tab);
      any = true;
    }
  }
  if (any) changed();
}

/** Opens `spec` in its window; its tabs show "Opened in another window" here meanwhile. */
export async function openPopout(spec: PopoutSpec): Promise<void> {
  // A tab popped out in another window before goes to this one.
  for (const tab of spec.tabs) popped.set(tab.path, spec.label);
  specs.set(spec.label, spec);
  changed();
  try {
    await api.popoutOpen(spec.label, spec.title, spec);
  } catch (e: unknown) {
    forget(spec.label);
    notify.error('Couldn’t open the window', e);
  }
}

/**
 * What the open window `label` shows now: told to it when it changed. Null for a window whose only tab closed: it
 * closes. A session's window stays open when its last tab closes, for the next one.
 */
export function syncPopout(label: string, spec: PopoutSpec | null) {
  const before = specs.get(label);
  if (!before) return;
  if (!spec) {
    bringBack(label);
    return;
  }
  if (JSON.stringify(before) === JSON.stringify(spec)) return;
  specs.set(label, spec);
  const now = new Set(spec.tabs.map((t) => t.path));
  let moved = false;
  for (const tab of before.tabs) {
    if (!now.has(tab.path) && popped.get(tab.path) === label) moved = popped.delete(tab.path);
  }
  for (const path of now) {
    if (popped.get(path) === label) continue;
    popped.set(path, label);
    moved = true;
  }
  if (moved) changed();
  api.popoutUpdate(label, spec.title, spec).catch(() => {});
}

/** Closes the window: its tabs come back here. */
export function bringBack(label: string) {
  forget(label);
  api.popoutClose(label).catch(() => {});
}

export function focusPopout(label: string) {
  api.popoutFocus(label).catch(() => forget(label));
}

/** The main window learns that a pop-out window closed (natively, or a browser tab in the preview). */
function listenForClosed() {
  if (native) {
    void listen<{ label: string }>('popout-closed', (e) => forget(e.payload.label));
    return;
  }
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel('ava-popout');
  channel.onmessage = (e: MessageEvent<{ type: string; label: string }>) => {
    if (e.data.type === 'closed') forget(e.data.label);
  };
}

const isPopoutPage =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('window') === 'popout';
if (typeof window !== 'undefined' && !isPopoutPage) listenForClosed();

const TITLE_EVENT = 'popout-title';
type TitleMessage = { path: string; title: string };

/** In the pop-out page: a program renamed its terminal, whose tab the main window keeps. */
export function tellTitle(path: string, title: string) {
  const message: TitleMessage = { path, title };
  if (native) void emit(TITLE_EVENT, message);
  else pageChannel?.postMessage({ type: 'title', ...message });
}

/** In the main window: the titles given in the pop-out windows. */
export function onPopoutTitle(told: (path: string, title: string) => void): () => void {
  if (native) {
    const unlisten = listen<TitleMessage>(TITLE_EVENT, (e) => told(e.payload.path, e.payload.title));
    return () => void unlisten.then((stop) => stop());
  }
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const channel = new BroadcastChannel('ava-popout');
  channel.onmessage = (e: MessageEvent<{ type: string } & TitleMessage>) => {
    if (e.data.type === 'title') told(e.data.path, e.data.title);
  };
  return () => channel.close();
}

/** In the pop-out page: its label, from the address. */
export function popoutPageLabel(): string | null {
  if (!isPopoutPage) return null;
  return new URLSearchParams(window.location.search).get('id');
}

let pageChannel: BroadcastChannel | null = null;

/**
 * In the pop-out page: `onSpec` runs when what it shows changed (the main window's tabs did, or it was opened again).
 * In the preview (a browser tab), it also tells the main page it closed, and closes when asked.
 */
export function bindPopoutPage(label: string, onSpec: () => void): () => void {
  if (native) {
    const unlisten = listen('popout-spec', onSpec);
    return () => void unlisten.then((stop) => stop());
  }
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const channel = new BroadcastChannel('ava-popout');
  pageChannel = channel;
  const closed = () => channel.postMessage({ type: 'closed', label });
  channel.onmessage = (e: MessageEvent<{ type: string; label: string }>) => {
    if (e.data.type === 'close' && e.data.label === label) {
      closed();
      window.close();
    }
    if (e.data.type === 'spec' && e.data.label === label) onSpec();
  };
  window.addEventListener('pagehide', closed);
  return () => {
    window.removeEventListener('pagehide', closed);
    channel.close();
  };
}
