import type { AvaLook } from '@ava/ui/types.ts';

import type { Presence } from './api';
import { knownLook, seededAva } from './avaIcon';

/**
 * What an AVA is doing, shown by the animated rig (`components/ava/AvaRig.tsx`): a face, a prop in its hand, a way of
 * moving and sometimes a little sign above it. The agents' presence picks one (`avaStateOf`), the companion follows the
 * agents' mood, the Room puts each agent's AVA where its work is.
 */
export type AvaState =
  | 'idle'
  | 'walkLeft'
  | 'walkRight'
  | 'jump'
  | 'wave'
  | 'happy'
  | 'sad'
  | 'crying'
  | 'coding'
  | 'reading'
  | 'thinking'
  | 'waiting'
  | 'review'
  | 'failed'
  | 'sleeping'
  | 'celebrating';

export const AVA_STATES: { id: AvaState; label: string }[] = [
  { id: 'idle', label: 'Idle' },
  { id: 'walkLeft', label: 'Walking left' },
  { id: 'walkRight', label: 'Walking right' },
  { id: 'jump', label: 'Jumping' },
  { id: 'wave', label: 'Waving' },
  { id: 'happy', label: 'Happy' },
  { id: 'sad', label: 'Sad' },
  { id: 'crying', label: 'Crying' },
  { id: 'coding', label: 'Coding' },
  { id: 'reading', label: 'Reading' },
  { id: 'thinking', label: 'Thinking' },
  { id: 'waiting', label: 'Needs you' },
  { id: 'review', label: 'Review' },
  { id: 'failed', label: 'Failed' },
  { id: 'sleeping', label: 'Sleeping' },
  { id: 'celebrating', label: 'Celebrating' },
];

/** What an agent's last event is about: reading and looking things up read a book, the rest types. */
const READING = new Set(['reading', 'searching', 'researching', 'prompt']);

/**
 * An agent's state from its presence: working codes (or reads, by what it last did), waiting asks for you, blocked is
 * stuck, idle rests. `done` marks a turn just finished.
 */
export function avaStateOf(presence: Presence | 'disabled', lastKind?: string | null, done = false): AvaState {
  if (presence === 'working') return lastKind && READING.has(lastKind) ? 'reading' : 'coding';
  if (presence === 'waiting') return 'waiting';
  if (presence === 'blocked') return 'failed';
  if (done) return 'celebrating';
  return presence === 'offline' || presence === 'disabled' ? 'sleeping' : 'idle';
}

/** A bot's AVA, or the one its id gives it (the same on every load). */
export function lookOfBot(bot: { id: string; ava?: AvaLook | null } | null | undefined, seed: string): AvaLook {
  return knownLook(bot?.ava) ?? seededAva(bot?.id || seed);
}
