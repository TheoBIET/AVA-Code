import type { Bot, Presence } from '@/lib/api';
import { PRESENCE_DOT, PRESENCE_LABEL } from '@/lib/workforce';

import { inkFor } from '../ProjectBanner';

/** A bot's face: its emoji on a squircle tinted with its colour, and its state as a dot when given. */
export function BotAvatar({
  bot,
  size = 28,
  presence,
}: {
  bot: Pick<Bot, 'emoji' | 'color' | 'name' | 'id'> | null;
  size?: number;
  presence?: Presence | 'disabled';
}) {
  const ink = inkFor(bot?.color || 'gray', bot?.id ?? 'bot');
  return (
    <span className="relative inline-grid shrink-0" style={{ width: size, height: size }}>
      <span
        className="grid place-items-center squircle select-none"
        style={{ background: ink(22), fontSize: Math.round(size * 0.52), width: size, height: size }}
        aria-hidden
      >
        {bot?.emoji || bot?.name.slice(0, 1).toUpperCase() || '?'}
      </span>
      {presence && (
        <span
          title={PRESENCE_LABEL[presence]}
          className={`absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-panel ${PRESENCE_DOT[presence]} ${
            presence === 'working' ? 'motion-safe:animate-pulse' : ''
          }`}
        />
      )}
    </span>
  );
}
