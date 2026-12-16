import { describe, expect, test } from 'vitest';

import { applyChanges } from './browserCanvas';
import { EditQueue } from './editQueue';
import { moveChanges } from './selection';
import type { CanvasState, Change } from './types';

function state(revision: number, x: number, root = '/r'): CanvasState {
  return {
    root,
    file: `${root}/.ava/design/canvas.json`,
    exists: true,
    revision,
    canvas: {
      version: 1,
      background: 'auto',
      pages: [
        {
          id: 'p1',
          name: 'Page',
          sections: [],
          frames: [{ id: 'b', name: 'B', url: '/', x, y: 0, width: 1440, height: 900, z: 1 }],
          images: [],
        },
      ],
      picks: {},
      comments: [],
      proofs: [],
    },
    broken: null,
    canUndo: revision > 0,
    canRedo: false,
    author: null,
    label: null,
    touched: [],
  };
}

/** A backend that answers a moment later; the view's own state never catches up (React has not rendered). */
function backend(start: CanvasState) {
  let shown = start;
  const send = async (_label: string, changes: Change[]) => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    shown = { ...shown, revision: shown.revision + 1, canvas: applyChanges(shown.canvas, changes) };
    return shown;
  };
  return { send, now: () => shown };
}

const xOf = (s: CanvasState | null) => s?.canvas.pages[0]?.frames[0]?.x;
const nudge = (s: CanvasState) => {
  const page = s.canvas.pages[0];
  return page ? moveChanges(page, s.canvas.picks, { b: { x: 1, y: 0 } }) : [];
};

describe('the edit queue', () => {
  test('two queued nudges add up, whatever the view shows', async () => {
    const stale = state(0, 100);
    const server = backend(stale);
    const queue = new EditQueue(server.send, () => stale);
    await Promise.all([queue.run('Move B', nudge), queue.run('Move B', nudge)]);
    expect(xOf(server.now())).toBe(102);
  });

  test('a newer state from the view wins over the last answer, another root starts over', async () => {
    const server = backend(state(0, 100));
    let view = state(0, 100);
    const queue = new EditQueue(server.send, () => view);
    await queue.run('Move B', nudge);
    // An agent's batch arrived since: the view is ahead of the last answer.
    view = state(5, 500);
    expect(xOf(queue.state())).toBe(500);
    view = state(0, 7, '/other');
    expect(xOf(queue.state())).toBe(7);
  });

  test('an undo pressed while nudges are queued waits for them, and what follows builds on its answer', async () => {
    const stale = state(0, 100);
    const server = backend(stale);
    const queue = new EditQueue(server.send, () => stale);
    const log: string[] = [];
    const undo = async () => {
      log.push(`undo at x=${xOf(server.now())}`);
      await new Promise((resolve) => setTimeout(resolve, 1));
      // The backend puts back the canvas before the last nudge.
      const back = { ...server.now(), revision: server.now().revision + 1 };
      back.canvas = applyChanges(back.canvas, [{ op: 'updateFrame', id: 'b', set: { x: 101 } }]);
      return back;
    };
    const first = queue.run('Move B', nudge);
    const second = queue.run('Move B', nudge);
    const undone = queue.after(undo);
    const third = queue.run('Move B', nudge);
    await Promise.all([first, second, undone]);
    const last = await third;
    expect(log).toEqual(['undo at x=102']);
    // Built on the undo's answer (101), not on the second nudge's (102).
    expect(xOf(last)).toBe(102);
    expect(xOf(await undone)).toBe(101);
  });

  test('an empty batch is not sent', async () => {
    const server = backend(state(0, 100));
    const queue = new EditQueue(server.send, () => state(0, 100));
    expect(await queue.run('Nothing', () => [])).toBeNull();
    expect(server.now().revision).toBe(0);
  });
});
