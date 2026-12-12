// The commit graph's lanes: commits in topological order (newest first) laid out in columns, each row with the lines
// that cross it. Pure: tested in Node (`graph.test.ts`), drawn by `CommitGraph.tsx`.

/** A line through a row's half: from a lane at its top (or the commit's dot) to a lane at its bottom. */
export type Segment = { from: number; to: number; color: number };

export type GraphRow = {
  /** The commit's lane. */
  lane: number;
  /** The lines in the row's top half (lane at the top → lane at the dot's height) and its bottom half. */
  top: Segment[];
  bottom: Segment[];
  /** Lanes the row is wide. */
  width: number;
};

/** The categorical colours a lane cycles through (the accent, then the series). */
export const LANE_COLORS = [
  'var(--color-accent)',
  'var(--color-series-3)',
  'var(--color-series-2)',
  'var(--color-series-5)',
  'var(--color-series-4)',
];

const colorOf = (lane: number) => lane % LANE_COLORS.length;

/**
 * Lays the commits out: each lane waits for the next commit of a line of history (its first parent); a merge opens
 * lanes for its other parents; lanes waiting for the same commit join at it. A freed lane is reused.
 */
export function graphRows(commits: { hash: string; parents: string[] }[]): GraphRow[] {
  const lanes: (string | null)[] = [];
  const rows: GraphRow[] = [];
  for (const commit of commits) {
    // A branch tip nothing waits for starts at its dot, in the first free lane.
    let lane = lanes.indexOf(commit.hash);
    const before = lanes.slice();
    if (lane < 0) {
      lane = lanes.indexOf(null);
      if (lane < 0) lane = lanes.length;
      lanes[lane] = commit.hash;
    }
    for (let i = 0; i < lanes.length; i++) if (lanes[i] === commit.hash) lanes[i] = null;
    const [first, ...others] = commit.parents;
    lanes[lane] = first ?? null;
    for (const parent of others) {
      if (lanes.includes(parent)) continue;
      let free = lanes.findIndex((l, i) => l === null && i !== lane);
      if (free < 0) free = lanes.length;
      lanes[free] = parent;
    }
    const after = lanes.slice();
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop();

    const top: Segment[] = [];
    before.forEach((hash, i) => {
      if (hash === null) return;
      top.push({ from: i, to: hash === commit.hash ? lane : i, color: colorOf(i) });
    });
    const bottom: Segment[] = [];
    after.forEach((hash, j) => {
      if (hash === null || j === lane) return;
      // A line passing by, untouched by this commit.
      if (before[j] === hash) bottom.push({ from: j, to: j, color: colorOf(j) });
    });
    for (const parent of commit.parents) {
      const target = after.indexOf(parent);
      if (target >= 0) bottom.push({ from: lane, to: target, color: colorOf(target === lane ? lane : target) });
    }
    rows.push({ lane, top, bottom, width: Math.max(before.length, after.length, lane + 1) });
  }
  return rows;
}
