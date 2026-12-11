import { type Room, ROOMS } from '@/lib/room';

/**
 * The office: one island of 28 by 18 units. A corridor runs along z = 0; desks and the library are north of it, the lab,
 * the dormitory and the launch pad south. Pets walk position, door, corridor, the target's door, slot.
 */
export type Point = readonly [x: number, z: number];

export const ISLAND = { w: 28, d: 18 };
export const CORRIDOR = 1.2;

/** Each room's floor: centre and size. */
export const FLOORS: Record<Room, { x: number; z: number; w: number; d: number }> = {
  desks: { x: -7, z: -5.1, w: 14, d: 7.8 },
  library: { x: 7, z: -5.1, w: 14, d: 7.8 },
  lab: { x: -9.25, z: 5.1, w: 9.5, d: 7.8 },
  dorm: { x: 0, z: 5.1, w: 9, d: 7.8 },
  launchpad: { x: 9.25, z: 5.1, w: 9.5, d: 7.8 },
};

/** The door of each room on the corridor, and where the corridor runs under it. */
export const DOORS: Record<Room, { door: Point; hub: Point }> = {
  desks: { door: [-7, -CORRIDOR], hub: [-7, 0] },
  library: { door: [7, -CORRIDOR], hub: [7, 0] },
  lab: { door: [-9.25, CORRIDOR], hub: [-9.25, 0] },
  dorm: { door: [0, CORRIDOR], hub: [0, 0] },
  launchpad: { door: [9.25, CORRIDOR], hub: [9.25, 0] },
};

/** Where an agent stands in a room: eight desks, six places in the library, four in the lab, four beds, four spots. */
export const SLOTS: Record<Room, Point[]> = {
  desks: [-6.2, -3].flatMap((z) => [-10.9, -8.3, -5.7, -3.1].map((x): Point => [x, z])),
  library: [
    [3.6, -7.3],
    [6.2, -7.3],
    [8.8, -7.3],
    [11.4, -7.3],
    [5, -3.4],
    [9.5, -3.4],
  ],
  lab: [
    [-11.6, 3.7],
    [-9.2, 3.7],
    [-6.8, 3.7],
    [-9.2, 7],
  ],
  dorm: [
    [-2.7, 7.2],
    [-0.9, 7.2],
    [0.9, 7.2],
    [2.7, 7.2],
  ],
  launchpad: [
    [6.6, 3.5],
    [11.9, 3.5],
    [6.6, 7.7],
    [11.9, 7.7],
  ],
};

/** Which room a point is in, or `null` on the corridor and outside. */
export function roomAt([x, z]: Point): Room | null {
  for (const { id } of ROOMS) {
    const f = FLOORS[id];
    if (Math.abs(x - f.x) <= f.w / 2 && Math.abs(z - f.z) <= f.d / 2) return id;
  }
  return null;
}

/** The way from `from` to a slot: out of its room by the door, along the corridor, in by the target's door. */
export function pathTo(from: Point, room: Room, slot: Point): Point[] {
  const target = DOORS[room];
  const here = roomAt(from);
  const out: Point[] = [];
  if (here === room) return [slot];
  if (here) out.push(DOORS[here].door, DOORS[here].hub);
  else out.push([from[0], 0]);
  out.push(target.hub, target.door, slot);
  return out;
}

/** A stable seat: the same agent keeps its place while others come and go. */
export function seatFor(key: string, taken: Set<number>, count: number): number {
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  for (let i = 0; i < count; i++) {
    const seat = (hash + i) % count;
    if (!taken.has(seat)) return seat;
  }
  return hash % count;
}

export type Bed = { at: Point; scale: number };

/** The dormitory always has this many beds at least, so it reads as one even with a single agent. */
const MIN_BEDS = 6;

/**
 * Every agent owns a bed, including those currently working, so activity never reshuffles the sleeping places. Spare
 * beds (keys `spare:n`) fill the dormitory up to `MIN_BEDS`.
 */
export function assignBeds(agents: { key: string }[]): Map<string, Bed> {
  const keys = agents.map((a) => a.key).sort((a, b) => a.localeCompare(b));
  for (let i = keys.length; i < MIN_BEDS; i++) keys.push(`spare:${i}`);
  const columns = Math.max(1, Math.ceil(Math.sqrt(keys.length * 1.2)));
  const rows = Math.max(1, Math.ceil(keys.length / columns));
  const width = 7.4 / columns;
  const depth = 5.6 / rows;
  return new Map(
    keys.map((key, i) => {
      const row = Math.floor(i / columns);
      // A short last row stays centred under the others.
      const inRow = Math.min(columns, keys.length - row * columns);
      const at: Point = [((i % columns) - (inRow - 1) / 2) * width, 8 - row * depth - depth / 2];
      return [key, { at, scale: Math.min(1.15, width / 1.7, depth / 1.7) }];
    }),
  );
}

/**
 * Where each agent stands. An agent keeps its own desk wherever it goes, so it comes back to it; in the other rooms
 * the ones present share the places.
 */
export function assignSlots(agents: { key: string; room: Room }[], beds = assignBeds(agents)): Map<string, Point> {
  const sorted = [...agents].sort((a, b) => a.key.localeCompare(b.key));
  const desks = new Map<string, number>();
  const taken = new Set<number>();
  for (const agent of sorted) {
    const seat = seatFor(agent.key, taken, SLOTS.desks.length);
    taken.add(seat);
    desks.set(agent.key, seat);
  }
  const out = new Map<string, Point>();
  const used: Record<Room, Set<number>> = {
    desks: new Set(),
    library: new Set(),
    lab: new Set(),
    launchpad: new Set(),
    dorm: new Set(),
  };
  for (const agent of sorted) {
    const bed = beds.get(agent.key);
    if (agent.room === 'dorm' && bed) {
      out.set(agent.key, bed.at);
      continue;
    }
    const slots = SLOTS[agent.room];
    const seat =
      agent.room === 'desks' ? (desks.get(agent.key) ?? 0) : seatFor(agent.key, used[agent.room], slots.length);
    used[agent.room].add(seat);
    out.set(agent.key, slots[seat] ?? slots[0] ?? [0, 0]);
  }
  return out;
}
