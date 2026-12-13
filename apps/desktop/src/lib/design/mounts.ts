// Which frames hold a live iframe: the ones wanted live are mounted while there is room, the ones no longer wanted are
// captured to their thumbnail first (one capture at a time, `TaskQueue`) and only then let go, so there are never more
// than `max` pages at once.

export type MountPlan = {
  /** Frames to mount now, in the order they are wanted. */
  mount: string[];
  /** Mounted frames no longer wanted: capture, then unmount. */
  retire: string[];
  /** Frames being retired that are wanted again: their capture is cancelled and they stay. */
  revive: string[];
  /** Frames being retired whose capture has not started, let go at once: frames wanted live wait for their room. */
  drop: string[];
};

/** `capturing`: the retiring frames whose capture runs (they finish it). */
export function planMounts(
  mounted: ReadonlySet<string>,
  wanted: ReadonlySet<string>,
  retiring: ReadonlySet<string>,
  max: number,
  capturing: ReadonlySet<string> = new Set(),
): MountPlan {
  const revive = [...retiring].filter((id) => wanted.has(id) && mounted.has(id));
  const retire = [...mounted].filter((id) => !wanted.has(id) && !retiring.has(id));
  const room = Math.max(0, max - mounted.size);
  const waiting = [...wanted].filter((id) => !mounted.has(id));
  const mount = waiting.slice(0, room);
  const short = waiting.length - mount.length;
  const drop = [...retiring]
    .filter((id) => mounted.has(id) && !wanted.has(id) && !capturing.has(id))
    .slice(0, Math.max(0, short));
  return { mount, retire, revive, drop };
}

type Job = { key: string; run: (signal: AbortSignal) => Promise<void>; done: () => void; abort: AbortController };

/**
 * Tasks run `concurrency` at a time, in order, each under a key. Cancelling a waiting task drops it; cancelling a running
 * one aborts its signal and frees its slot at once. Every `add` resolves when its task ends, fails or is cancelled.
 */
export class TaskQueue {
  private waiting: Job[] = [];
  private running = new Map<string, Job>();

  constructor(private readonly concurrency = 1) {}

  add(key: string, run: (signal: AbortSignal) => Promise<void>): Promise<void> {
    return new Promise<void>((resolve) => {
      this.waiting.push({ key, run, done: resolve, abort: new AbortController() });
      this.pump();
    });
  }

  /** The keys of the tasks running now. */
  runningKeys(): string[] {
    return [...this.running.keys()];
  }

  has(key: string): boolean {
    return this.running.has(key) || this.waiting.some((j) => j.key === key);
  }

  cancel(key: string) {
    for (const job of this.waiting.filter((j) => j.key === key)) job.done();
    this.waiting = this.waiting.filter((j) => j.key !== key);
    const job = this.running.get(key);
    if (job) {
      job.abort.abort();
      this.finish(job);
    }
  }

  private finish(job: Job) {
    if (this.running.get(job.key) !== job) return;
    this.running.delete(job.key);
    job.done();
    this.pump();
  }

  private pump() {
    while (this.running.size < this.concurrency) {
      const job = this.waiting.shift();
      if (!job) return;
      this.running.set(job.key, job);
      let work: Promise<void>;
      try {
        work = job.run(job.abort.signal);
      } catch {
        work = Promise.resolve();
      }
      work.catch(() => {}).finally(() => this.finish(job));
    }
  }
}
