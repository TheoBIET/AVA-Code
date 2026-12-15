import { AGENT_NAMES } from '@ava/ui/types.ts';
import { listen } from '@tauri-apps/api/event';
import { useSyncExternalStore } from 'react';

import { type LimitReopen, type LimitStop, api } from './api';
import { native } from './native';
import { notify } from './notify';
import { type CutOff, queueResume } from './resume';

/*
 * "Resume when it resets" (limit_resume.rs): the agents stopped by a usage limit that AVA can resume, and those that
 * wait for their reset. The backend keeps them, watches the clock and prompts the agents; the page only shows them,
 * and opens again the conversations whose terminal or chat is gone.
 */

const STOPS_CHANGED = 'limit-stops-changed';
const REOPEN = 'limit-reopen';

let stops: LimitStop[] = [];
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;

function set(list: LimitStop[]) {
  stops = list;
  for (const listener of listeners) listener();
}

const load = () => void api.limitStops().then(set, () => {});

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!stop) {
    load();
    const unlisten = native ? listen(STOPS_CHANGED, load) : null;
    stop = () => void unlisten?.then((f) => f());
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stop?.();
      stop = null;
    }
  };
}

/** The agents stopped by a limit that AVA can resume, followed while something shows them. */
export function useLimitStops(): LimitStop[] {
  return useSyncExternalStore(subscribe, () => stops);
}

/** Resumes the agents stopped in `folder` when their limit resets. */
export function resumeAtReset(folder: string) {
  api.limitResume(folder).then(set, (e: unknown) => notify.error('Couldn’t set it to resume', e));
}

export function cancelResume(folder: string) {
  api.limitResumeCancel(folder).then(set, (e: unknown) => notify.error('Couldn’t cancel it', e));
}

/** A conversation to open again, as the resume after a restart takes it (`lib/resume.ts`). */
function asCutOff(r: LimitReopen): CutOff {
  return {
    projectId: r.projectId,
    agent: r.agent,
    workspace: r.folder,
    dir: r.folder,
    title: `${AGENT_NAMES[r.agent]} · ${r.folder.split('/').pop() ?? ''}`,
    cwd: r.folder,
    conversation: r.conversation,
    started: r.started,
    ...(r.chat ? { ui: 'chat' as const, chatId: r.chat } : {}),
    limit: { prompt: r.prompt, account: r.account, member: r.member },
  };
}

/**
 * Opens again the conversations due whose terminal or chat is gone, now and each time the backend says some are: in
 * their project's view, which `open` mounts. Each is given once, so nothing resumes twice.
 */
export function followReopens(open: (projectId: string) => void): () => void {
  const take = () =>
    void api.limitTakeReopens().then(
      (list) => {
        for (const r of list) open(r.projectId);
        if (list.length) queueResume(list.map(asCutOff));
      },
      () => {},
    );
  take();
  const unlisten = native ? listen(REOPEN, take) : null;
  return () => void unlisten?.then((f) => f());
}
