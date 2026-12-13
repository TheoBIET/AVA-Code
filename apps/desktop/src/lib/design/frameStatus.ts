// What a frame is doing, from the iframe's own events and its frame agent's messages. The agent says `ready` when a
// page of the app has it; a page that loads without saying so within `READY_MS` is not the app's (a link to another
// site was followed): the frame has "left" the app.

/** How long a loaded page has to say `ready`. */
export const READY_MS = 5000;
/** A `ready` this close to a load belongs to the page that loaded (the two can arrive in either order). */
const PAIR_MS = 250;
const DOWN = "The dev server isn't answering.";

export type FrameStatus = {
  kind: 'loading' | 'live' | 'left' | 'error';
  /** The page the frame shows (live) or was asked for. */
  url: string;
  /** When it came to this kind. */
  since: number;
  /** Why it is in error; on a live frame, the page's last script error. */
  message?: string;
  /** When the iframe last fired `load`. */
  loadAt?: number;
  /**
   * For a page that spoke (`ready`, or the proxy's `down`): whether the iframe's `load` of that page came. A later
   * `load` with nothing said is another page.
   */
  loaded?: boolean;
};

export type FrameEvent =
  /** The iframe's `load`: a page finished loading. */
  | { type: 'load'; at: number }
  | { type: 'ready'; url: string; at: number }
  /** The proxy's "isn't answering" page (the agent's `down`). */
  | { type: 'down'; at: number }
  | { type: 'navigated'; url: string; at: number }
  | { type: 'tick'; at: number }
  /** The iframe failed, or the page reported a script error (`error` of the agent). */
  | { type: 'error'; message: string; at: number };

/** A frame that was just given its address. */
export function frameLoading(url: string, at: number): FrameStatus {
  return { kind: 'loading', url, since: at };
}

/** Whether a page that speaks at `at` is the one whose load came last. */
function samePage(status: FrameStatus, at: number): boolean {
  return status.loadAt !== undefined && at - status.loadAt <= PAIR_MS && status.loaded !== false;
}

export function nextFrameStatus(status: FrameStatus, event: FrameEvent): FrameStatus {
  const { loadAt } = status;
  const spoke = (kind: 'live' | 'error', url: string, message?: string): FrameStatus => ({
    kind,
    url,
    since: event.at,
    ...(message === undefined ? {} : { message }),
    ...(loadAt === undefined ? {} : { loadAt }),
    loaded: samePage(status, event.at),
  });
  switch (event.type) {
    case 'load':
      // The load of the page that spoke.
      if (status.loaded === false) return { ...status, loaded: true, loadAt: event.at };
      return { kind: 'loading', url: status.url, since: event.at, loadAt: event.at };
    case 'ready':
      // The same page saying it again (a React app once mounted) keeps its pairing.
      if (status.kind === 'live' && status.loaded === true && samePage(status, event.at)) {
        return { ...status, url: event.url };
      }
      return spoke('live', event.url);
    case 'down':
      return spoke('error', status.url, DOWN);
    case 'navigated':
      if (status.kind === 'live') return { ...status, url: event.url };
      return spoke('live', event.url);
    case 'tick':
      if (status.kind === 'loading' && loadAt !== undefined && event.at - loadAt > READY_MS) {
        return { kind: 'left', url: status.url, since: event.at };
      }
      return status;
    case 'error':
      if (status.kind === 'live') return { ...status, message: event.message };
      return { kind: 'error', url: status.url, since: event.at, message: event.message };
  }
}
