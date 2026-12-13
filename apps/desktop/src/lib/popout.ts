import { listen } from '@tauri-apps/api/event';
import { useSyncExternalStore } from 'react';

import { api } from './api';
import { native } from './native';
import { notify } from './notify';

/**
 * Pop-out windows: a session (its agents' terminals and chats) or one chat in a window of its own (popout.rs). The
 * window loads this page with `?window=popout&id=<label>` and draws only those panes, attached to the same processes
 * (`terminalAttach`, `chatAttach`); the main window shows "Opened in another window" in their place, and takes them
 * back when the window closes. In a plain browser (`pnpm dev:web`) the window is a browser tab.
 */

/** A terminal or chat tab shown in a pop-out window, with the process it attaches to. */
export type PopoutTab = {
  /** The tab's key in the main window (`terminal:…`, `chat:…`). */
  path: string;
  kind: 'terminal' | 'chat';
  title: string;
  agent: string | null;
  /** The folder the agent works in: the session's, or the project's. */
  workspace: string | null;
  /** The terminal's PTY or the chat's process; null when it has none (it waits for its turn, or ended). */
  process: number | null;
  conversation: string | null;
  member: string | null;
};

export type PopoutSpec = {
  label: string;
  title: string;
  projectId: string;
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
      'Open an agent in this session first: its terminal or chat can then have a window of its own.',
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

/** The labels of the windows open, for the session rows and menus. */
export function poppedLabel(tab: string): string | null {
  return popped.get(tab) ?? null;
}

function forget(label: string) {
  let any = false;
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
  changed();
  try {
    await api.popoutOpen(spec.label, spec.title, spec);
  } catch (e: unknown) {
    forget(spec.label);
    notify.error('Couldn’t open the window', e);
  }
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

/** In the pop-out page: its label, from the address. */
export function popoutPageLabel(): string | null {
  if (!isPopoutPage) return null;
  return new URLSearchParams(window.location.search).get('id');
}

/** In the pop-out page (a browser tab in the preview): tells the main page it closed, and closes when asked. */
export function bindPopoutPage(label: string): () => void {
  if (native || typeof BroadcastChannel === 'undefined') return () => {};
  const channel = new BroadcastChannel('ava-popout');
  const closed = () => channel.postMessage({ type: 'closed', label });
  channel.onmessage = (e: MessageEvent<{ type: string; label: string }>) => {
    if (e.data.type === 'close' && e.data.label === label) {
      closed();
      window.close();
    }
  };
  window.addEventListener('pagehide', closed);
  return () => {
    window.removeEventListener('pagehide', closed);
    channel.close();
  };
}
