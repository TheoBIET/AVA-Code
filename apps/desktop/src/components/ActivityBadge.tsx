import { BellIcon } from '@getnothing/icons';

import type { Activity } from '@/lib/activity';

/**
 * The agents' state on a corner of a session's mark or a project's logo, as Discord counts on a server: a coral "?"
 * when one asks a question, an amber bell when one needs you otherwise, an iris spinner with how many work. A ring in
 * the colour of what it sits on keeps it readable over any logo. `count` shows the number of agents working (a
 * project's always; a session's only past one, its mark already says one works).
 */
export function ActivityBadge({
  activity,
  size = 16,
  ring = 'var(--color-glass-ring)',
  showCount = true,
  className = 'absolute -right-1 -bottom-1',
}: {
  activity: Activity | null;
  /** Its height in pixels: 14 on the sidebar's marks, 16 on the rail's. */
  size?: number;
  /** The colour around it: what it sits on. */
  ring?: string;
  /** Whether a spinner alone (one agent working) shows at all. */
  showCount?: boolean;
  className?: string;
}) {
  if (!activity) return null;
  if (activity.kind === 'working' && !showCount && activity.count < 2) return null;
  const style = { height: size, minWidth: size, boxShadow: `0 0 0 2px ${ring}` };
  const base = `pointer-events-none z-[1] inline-flex items-center justify-center rounded-full font-bold leading-none ${className}`;
  if (activity.kind === 'asking') {
    return (
      <span
        role="img"
        aria-label={activity.label}
        title={activity.label}
        style={{ ...style, fontSize: Math.round(size * 0.72) }}
        className={`${base} bg-danger text-on-danger`}
      >
        ?
      </span>
    );
  }
  if (activity.kind === 'attention') {
    return (
      <span
        role="img"
        aria-label={activity.label}
        title={activity.label}
        style={style}
        className={`${base} bg-warning text-window`}
      >
        <BellIcon aria-hidden style={{ width: size * 0.62, height: size * 0.62 }} variant="bold" />
      </span>
    );
  }
  return (
    <span
      role="img"
      aria-label={activity.label}
      title={activity.label}
      style={{ ...style, fontSize: Math.round(size * 0.64), gap: 1, paddingInline: Math.round(size * 0.2) }}
      className={`${base} num bg-accent text-on-accent`}
    >
      <svg
        viewBox="0 0 12 12"
        aria-hidden="true"
        className="shrink-0 animate-spin motion-reduce:animate-none"
        style={{ width: size * 0.5, height: size * 0.5 }}
      >
        <circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2" />
        <path d="M10.5 6A4.5 4.5 0 0 0 6 1.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
      {activity.count}
    </span>
  );
}
