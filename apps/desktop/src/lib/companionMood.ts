import type { MemberState } from './api';
import type { AvaState } from './avaState';
import type { SessionState } from './sessionActivity';

/** An agent's call for you counts this long: past it, it was answered elsewhere or left, and the companion lets go. */
const CALL_FRESH = 15 * 60_000;
/** Nothing from any agent for this long: the companion naps. */
const NAP_AFTER = 20 * 60_000;

/**
 * The companion's mood: waiting when an agent needs you now (a chat asking, or a running member whose last
 * word, recent, was a question), thinking while one works, happy when one has news, asleep after a long quiet. A
 * member left waiting or blocked long ago, or one no agent runs any more, is not a call: it kept the companion
 * waiting forever.
 */
export function companionMood(
  members: Record<string, MemberState>,
  sessions: ReadonlyMap<string, SessionState>,
  now = Date.now(),
): AvaState {
  const states = Object.values(members);
  const sessionList = [...sessions.values()];
  const calling = states.some(
    (s) => s.state === 'waiting' && s.running > 0 && s.last !== null && now - s.last.at < CALL_FRESH,
  );
  if (calling || sessionList.some((s) => s.asking)) return 'waiting';
  if (states.some((s) => s.state === 'working') || sessionList.some((s) => s.working)) return 'thinking';
  if (sessionList.some((s) => s.news)) return 'happy';
  const last = Math.max(0, ...states.map((s) => s.last?.at ?? 0));
  return now - last > NAP_AFTER ? 'sleeping' : 'idle';
}
