import type { Subagent } from './api';

/** How long it ran (or runs, as of `now`): `48s`, `2m 05s`, `1h 12m`. */
export function subagentDuration(subagent: Subagent, now: number): string | null {
  const start = subagent.startedAt ? Date.parse(subagent.startedAt) : Number.NaN;
  let ms = subagent.durationMs;
  if (ms === null && !Number.isNaN(start)) {
    let end = Number.NaN;
    if (subagent.endedAt) end = Date.parse(subagent.endedAt);
    else if (subagent.status === 'running') end = now;
    if (!Number.isNaN(end)) ms = Math.max(0, end - start);
  }
  if (ms === null) return null;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** `18.2k tokens`. */
export function subagentTokens(tokens: number | null): string | null {
  if (tokens === null) return null;
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(tokens >= 100_000 ? 0 : 1)}k tokens` : `${tokens} tokens`;
}
