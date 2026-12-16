// The canvas's edits one after another, each built from the newest canvas known: the backend's answer to the edit
// before it, or the view's state when that is newer (an agent's batch came in). React may not have shown the last
// answer yet when the next edit is built, so a nudge or a move never starts from a canvas an edit already replaced.
import type { CanvasState, Change, Page } from './types';

export type SendEdit = (label: string, changes: Change[]) => Promise<CanvasState | null>;

/** An edit of the page shown, built from its newest state (and the canvas's picks) once its turn comes. */
export type RunEdit = (
  label: string,
  build: (page: Page, picks: Record<string, string>) => Change[],
) => Promise<CanvasState | null>;

export class EditQueue {
  private last: CanvasState | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly send: SendEdit,
    private readonly view: () => CanvasState | null,
  ) {}

  /** The newest canvas: the last answer, unless the view's is newer or of another copy. */
  state(): CanvasState | null {
    const view = this.view();
    const last = this.last;
    if (!last || !view || view.root !== last.root || view.revision > last.revision) return view;
    return last;
  }

  /**
   * Runs `build` on the newest canvas once the edits before it are done, and sends its batch (none when it is empty).
   * Resolves with the backend's answer, or null.
   */
  run(label: string, build: (state: CanvasState) => Change[]): Promise<CanvasState | null> {
    const turn = this.tail.then(async () => {
      const state = this.state();
      if (!state) return null;
      const changes = build(state);
      if (changes.length === 0) return null;
      const next = await this.send(label, changes);
      if (next) this.last = next;
      return next;
    });
    // A failed edit does not stop the ones after it.
    this.tail = turn.catch(() => null);
    return turn;
  }

  /**
   * Runs `task` (an undo, a redo, an edit made elsewhere) once the edits before it are done; the canvas it answers with
   * is what the next edit builds on.
   */
  after(task: () => Promise<CanvasState | null>): Promise<CanvasState | null> {
    const turn = this.tail.then(async () => {
      const next = await task();
      if (next) this.last = next;
      return next;
    });
    this.tail = turn.catch(() => null);
    return turn;
  }
}
