import type { AgentKind } from '@/lib/api';

/** What an agent is doing, as its eyes show it. */
export type CreatureState = 'working' | 'waiting' | 'done' | 'idle';

/** Each provider's own colour: Claude's coral, OpenAI's green, the others from their brand. A plain branch is slate. */
const HUES: Record<AgentKind | 'none', string> = {
  claude: 'var(--ava-series-claude)',
  codex: 'var(--ava-series-codex)',
  cursor: 'var(--ava-agent-cursor)',
  antigravity: 'var(--ava-agent-antigravity)',
  kilo: 'var(--ava-agent-kilo)',
  none: 'var(--ava-agent-none)',
};

const LABELS: Record<CreatureState, string> = {
  working: 'working',
  waiting: 'waiting for you',
  done: 'done',
  idle: 'idle',
};

const BADGES: Record<Exclude<CreatureState, 'idle'>, string> = {
  working: 'bg-accent',
  waiting: 'bg-warning',
  done: 'bg-success',
};

/**
 * An agent as a small creature: a squircle in its provider's colour, lit from the top left like the glass. Claude's
 * wears a sprout, Codex's two round ears. The eyes say the state: on the work while it works, wide and up when it
 * waits for you, closed in a smile when done, shut when idle; a badge in the state's colour repeats it. Only an agent
 * waiting for you pulses, and only where `pulse` asks (one call for attention per screen).
 */
export function Creature({
  kind,
  state,
  size = 30,
  pulse = false,
  ring,
  title,
  className = '',
}: {
  /** The agent; null for a session with no agent. */
  kind: AgentKind | null;
  state: CreatureState;
  /** In pixels: 30 in the sidebar, 16 to 20 inline. */
  size?: number;
  pulse?: boolean;
  /** The colour around the badge: what the creature sits on (the panel by default, `--color-glass-ring` on glass). */
  ring?: string;
  /** The tooltip and accessible name; by default the state. */
  title?: string;
  className?: string;
}) {
  const hue = HUES[kind ?? 'none'];
  const label = title ?? LABELS[state];
  const badge = state === 'idle' ? null : BADGES[state];
  const small = size < 24;
  const badgeRing: Record<string, string> = { '--badge-ring': ring ?? 'var(--ava-panel)' };
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`relative inline-block shrink-0 ${className}`}
      style={{ ...badgeRing, width: size, height: size }}
    >
      <svg viewBox="0 0 32 32" aria-hidden="true" className="size-full overflow-visible">
        {kind === 'codex' && (
          <>
            <circle cx="8.6" cy="4.6" r="3.4" fill={hue} />
            <circle cx="23.4" cy="4.6" r="3.4" fill={hue} />
          </>
        )}
        {kind === 'claude' && (
          <path d="M16 -1.6v5.2M13.6 .8h4.8" stroke={hue} strokeWidth="2.2" strokeLinecap="round" />
        )}
        <path d="M16 2C27.2 2 30 5 30 17S27.2 31 16 31 2 28.2 2 17 4.8 2 16 2Z" fill={hue} />
        <ellipse
          cx="10"
          cy="7.4"
          rx="5"
          ry="2.2"
          fill="var(--ava-creature-eye)"
          opacity=".22"
          transform="rotate(-18 10 7.4)"
        />
        <Eyes state={state} />
        {state === 'waiting' && <circle cx="16" cy="23.2" r="1.5" fill="var(--ava-creature-pupil)" opacity=".55" />}
      </svg>
      {badge && (
        <i
          aria-hidden="true"
          className={`absolute rounded-full shadow-[0_0_0_2px_var(--badge-ring)] ${badge} ${
            small ? '-right-0.5 -bottom-0.5 size-2' : '-right-[3px] -bottom-[3px] size-[11px]'
          } ${pulse && state === 'waiting' ? 'creature-pulse' : ''}`}
        />
      )}
    </span>
  );
}

function Eyes({ state }: { state: CreatureState }) {
  if (state === 'done') {
    return (
      <path
        d="M9.5 15.5q2.5-3 5 0M17.5 15.5q2.5-3 5 0"
        fill="none"
        stroke="var(--ava-creature-eye)"
        strokeWidth="2"
        strokeLinecap="round"
      />
    );
  }
  if (state === 'idle') {
    return (
      <path
        d="M9.6 15h4.8M17.6 15h4.8"
        stroke="var(--ava-creature-eye)"
        strokeOpacity=".9"
        strokeWidth="2"
        strokeLinecap="round"
      />
    );
  }
  // Looking down at the work, or up at you.
  const [x, y] = state === 'waiting' ? [0, -1.4] : [1, 0.8];
  return (
    <>
      <rect x="8.6" y="10" width="6.4" height="8.6" rx="3.2" fill="var(--ava-creature-eye)" />
      <rect x="17" y="10" width="6.4" height="8.6" rx="3.2" fill="var(--ava-creature-eye)" />
      <circle cx={11.8 + x} cy={14.3 + y} r="1.9" fill="var(--ava-creature-pupil)" />
      <circle cx={20.2 + x} cy={14.3 + y} r="1.9" fill="var(--ava-creature-pupil)" />
    </>
  );
}
