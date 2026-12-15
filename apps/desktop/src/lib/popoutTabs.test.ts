import { describe, expect, it } from 'vitest';

import { type PopoutTab, tabsToShow } from './popoutTabs';

function tab(path: string, process: number | null): PopoutTab {
  return {
    path,
    kind: path.startsWith('chat:') ? 'chat' : 'terminal',
    title: path,
    agent: null,
    workspace: '/s/refunds',
    process,
    conversation: null,
    member: null,
  };
}

describe('pop-out windows', () => {
  it('follow the session’s tabs once their process runs', () => {
    const before = [tab('terminal:a', 4)];
    // A new agent tab joins when it has its process; a closed one goes; the order is the main window's.
    expect(tabsToShow([tab('chat:b', null), tab('terminal:a', 4)], before, true).map((t) => t.path)).toEqual([
      'terminal:a',
    ]);
    expect(tabsToShow([tab('chat:b', 9), tab('terminal:a', 4)], before, true).map((t) => t.path)).toEqual([
      'chat:b',
      'terminal:a',
    ]);
    expect(tabsToShow([tab('chat:b', 9)], before, true).map((t) => t.path)).toEqual(['chat:b']);
  });

  it('keep the process of a tab whose agent ended', () => {
    expect(tabsToShow([tab('terminal:a', null)], [tab('terminal:a', 4)], true)).toEqual([tab('terminal:a', 4)]);
  });

  it('show every tab in the preview, which replays recordings', () => {
    expect(tabsToShow([tab('terminal:a', null)], [], false)).toEqual([tab('terminal:a', null)]);
  });
});
