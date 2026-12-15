/* What a pop-out window shows of the main window's tabs (`lib/popout.ts`): pure, for the tests. */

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

/**
 * The tabs a window shows, of `tabs` (those it may show, in the main window's order), given what it showed `before`. In
 * the app (`attaches`) a pane attaches to a running process: a new tab waits for its own, and one whose process ended
 * keeps it, so its last words stay on screen.
 */
export function tabsToShow(tabs: PopoutTab[], before: PopoutTab[], attaches: boolean): PopoutTab[] {
  return tabs.flatMap((tab) => {
    const process = tab.process ?? before.find((t) => t.path === tab.path)?.process ?? null;
    return attaches && process === null ? [] : [{ ...tab, process }];
  });
}
