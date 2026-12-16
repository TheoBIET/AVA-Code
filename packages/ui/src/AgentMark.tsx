import { GitBranchIcon } from '@getnothing/icons';

import { BotAvatar } from './BotAvatar';
import { ProviderIcon } from './ProviderIcon';
import { AGENT_NAMES, type AgentKind, type BotLook, type Presence } from './types';

/** What an agent is doing: working, waiting for you, done with its turn, stopped before its task was done, or idle. */
export type AgentState = 'working' | 'waiting' | 'done' | 'stopped' | 'idle';

/** A bot as its mark needs it. */
export type MarkBot = BotLook;

export const AGENT_STATE_NAMES: Record<AgentState, string> = {
  working: 'working',
  waiting: 'waiting for you',
  done: 'done',
  stopped: 'stopped before finishing',
  idle: 'idle',
};

/** A team member's presence as a mark's state: blocked asks for you like a question does. */
export function presenceState(presence: Presence | 'disabled' | undefined): AgentState {
  if (presence === 'working') return 'working';
  if (presence === 'waiting' || presence === 'blocked') return 'waiting';
  return 'idle';
}

/** Each provider's own colour, tinting its tile. A session with no agent is slate. */
const HUES: Record<AgentKind | 'none', string> = {
  claude: 'var(--ava-series-claude)',
  codex: 'var(--ava-series-codex)',
  cursor: 'var(--ava-agent-cursor)',
  antigravity: 'var(--ava-agent-antigravity)',
  kilo: 'var(--ava-agent-kilo)',
  opencode: 'var(--ava-agent-opencode)',
  none: 'var(--ava-agent-none)',
};

const DOTS: Record<Exclude<AgentState, 'idle'>, string> = {
  working: 'bg-accent',
  waiting: 'bg-warning',
  done: 'bg-success',
  stopped: 'bg-danger',
};

const RING_COLOURS: Record<Exclude<AgentState, 'idle'>, string> = {
  working: 'var(--color-accent)',
  waiting: 'var(--color-warning)',
  done: 'var(--color-success)',
  stopped: 'var(--color-danger)',
};

/**
 * Who an agent is and what it does, wherever one appears. An agent shows its provider's logo (Claude, Codex, Cursor,
 * Antigravity, Kilo, OpenCode) on a squircle tinted with the provider's colour; a bot (a Team identity running on an agent) shows
 * its own face, emoji or picture, with the provider's logo in a small badge. The state is a dot at the bottom right (a
 * bot's badge takes it as its ring): iris working, amber waiting for you, mint done, none idle. Only waiting pulses,
 * and only where `pulse` asks: one call for attention per screen. Under 24 px the logo stands alone, without its tile.
 */
export function AgentMark({
  kind,
  bot = null,
  state = 'idle',
  size = 30,
  pulse = false,
  ring,
  title,
  className = '',
}: {
  /** The agent; null for a session with no agent. */
  kind: AgentKind | null;
  /** The bot it runs as, if any: its avatar leads, the provider goes to the badge. */
  bot?: MarkBot | null;
  state?: AgentState;
  /** In pixels: 24 in the sidebar, 28 in its rail, 40 on Home, 16 to 22 inline. */
  size?: number;
  pulse?: boolean;
  /** The colour around the badge: what the mark sits on (the panel by default, `--color-glass-ring` on glass). */
  ring?: string;
  /** The tooltip and accessible name; by default who it is and its state. */
  title?: string;
  className?: string;
}) {
  const who = bot?.name ?? (kind ? AGENT_NAMES[kind] : 'No agent');
  const label = title ?? (state === 'idle' ? who : `${who}, ${AGENT_STATE_NAMES[state]}`);
  const style: Record<string, string | number> = {
    '--badge-ring': ring ?? 'var(--ava-panel)',
    width: size,
    height: size,
  };
  const small = size < 24;
  const waiting = pulse && state === 'waiting' ? 'creature-pulse' : '';

  let face;
  let badge = null;
  if (bot) {
    face = <BotAvatar bot={bot} size={size} activity={state} />;
    // The provider in a small round badge, its ring in the state's colour; too small for a logo, the dot alone.
    if (kind && size >= 22) {
      const badgeSize = Math.max(14, Math.round(size * 0.44));
      badge = (
        <i
          aria-hidden="true"
          className={`absolute -right-[3px] -bottom-[3px] grid place-items-center rounded-full bg-panel ${waiting}`}
          style={{
            width: badgeSize,
            height: badgeSize,
            boxShadow: `0 0 0 ${state === 'idle' ? 1 : 1.5}px ${state === 'idle' ? 'var(--color-border-strong)' : RING_COLOURS[state]}, 0 0 0 ${state === 'idle' ? 2.5 : 3}px var(--badge-ring)`,
          }}
        >
          <ProviderIcon kind={kind} className="size-[62%]" />
        </i>
      );
    } else if (state !== 'idle') {
      badge = <Dot state={state} small={small} pulse={waiting} />;
    }
  } else {
    const tile = !small;
    face = (
      <span
        aria-hidden="true"
        className={`grid size-full place-items-center ${tile ? 'squircle' : ''}`}
        style={
          tile ? { background: `color-mix(in oklab, ${HUES[kind ?? 'none']} 16%, var(--ava-plate-2))` } : undefined
        }
      >
        {kind ? (
          <ProviderIcon kind={kind} className={tile ? 'size-[56%]' : 'size-full'} />
        ) : (
          <GitBranchIcon className={`text-muted ${tile ? 'size-[50%]' : 'size-full'}`} />
        )}
      </span>
    );
    if (state !== 'idle') badge = <Dot state={state} small={small} pulse={waiting} />;
  }

  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`relative inline-grid shrink-0 ${className}`}
      style={style}
    >
      {face}
      {badge}
    </span>
  );
}

function Dot({ state, small, pulse }: { state: Exclude<AgentState, 'idle'>; small: boolean; pulse: string }) {
  return (
    <i
      aria-hidden="true"
      className={`absolute rounded-full shadow-[0_0_0_2px_var(--badge-ring)] ${DOTS[state]} ${
        small ? '-right-0.5 -bottom-0.5 size-[7px]' : '-right-[3px] -bottom-[3px] size-[11px]'
      } ${pulse}`}
    />
  );
}
