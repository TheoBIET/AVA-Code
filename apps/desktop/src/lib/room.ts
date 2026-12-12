import type { Presence } from './api';
import type { AvaState } from './avaState';

/** The rooms of a project's office, and what each one is for. */
export type Room = 'desks' | 'library' | 'lab' | 'launchpad' | 'dorm';

export const ROOMS: { id: Room; label: string; detail: string }[] = [
  { id: 'desks', label: 'Desks', detail: 'editing, running commands, waiting for you' },
  { id: 'library', label: 'Library', detail: 'reading, searching, looking things up' },
  { id: 'lab', label: 'Lab', detail: 'running tests' },
  { id: 'launchpad', label: 'Launch pad', detail: 'shipping: pushes, releases, deploys' },
  { id: 'dorm', label: 'Dormitory', detail: 'idle or offline' },
];

/** What an AVA does in each room, for its card. */
export const ROOM_DOES: Record<Room, string> = {
  desks: 'it codes, or waits for you',
  library: 'it reads',
  lab: 'it thinks over the tests',
  launchpad: 'it celebrates a launch',
  dorm: 'it sleeps',
};

const LIBRARY = new Set(['reading', 'searching', 'researching', 'prompt']);

/** Where an agent is, from its presence and the kind of its last event. */
export function roomFor(presence: Presence | 'disabled', lastKind: string | null): Room {
  if (presence === 'idle' || presence === 'offline' || presence === 'disabled') return 'dorm';
  // Waiting and blocked agents stay at their desk, where the user finds them.
  if (presence === 'waiting' || presence === 'blocked') return 'desks';
  if (lastKind === 'testing') return 'lab';
  if (lastKind === 'deploying') return 'launchpad';
  if (lastKind && LIBRARY.has(lastKind)) return 'library';
  return 'desks';
}

/** What its AVA does: walking while it moves, else what the room is for. */
export function animFor(room: Room, presence: Presence | 'disabled', moving: boolean, screenDx: number): AvaState {
  if (moving) return screenDx < 0 ? 'walkLeft' : 'walkRight';
  switch (room) {
    case 'desks':
      if (presence === 'waiting') return 'waiting';
      return presence === 'blocked' ? 'failed' : 'coding';
    case 'library':
      return 'reading';
    case 'lab':
      return 'thinking';
    case 'launchpad':
      return 'celebrating';
    case 'dorm':
      return 'sleeping';
  }
}

/** The AVAs in the dormitory are dimmed and dream. */
export const sleeps = (room: Room) => room === 'dorm';
