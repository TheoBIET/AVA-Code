import type { Bot, Presence } from '@/lib/api';
import { PRESENCE_DOT, PRESENCE_LABEL } from '@/lib/workforce';

import { inkFor } from '../ProjectBanner';
import { BotFace, defaultFace, EMOJI_AVATAR, parseFace } from './botFaces';

/**
 * A bot's face, on a squircle: its drawn face, its picture, or its emoji on its colour; and its state as a dot when
 * given. A bot without an avatar AVA can show has the face AVA gives it (`defaultFace`).
 */
export function BotAvatar({
  bot,
  size = 28,
  presence,
}: {
  bot: (Pick<Bot, 'emoji' | 'color' | 'name' | 'id'> & { avatar?: string }) | null;
  size?: number;
  presence?: Presence | 'disabled';
}) {
  const avatar = bot?.avatar ?? '';
  const image = avatar.startsWith('data:image/');
  const face = parseFace(avatar) ?? (bot && avatar !== EMOJI_AVATAR && !image ? parseFace(defaultFace(bot.id)) : null);
  const ink = inkFor(bot?.color || 'gray', bot?.id ?? 'bot');
  let picture = (
    <span
      className="grid place-items-center squircle select-none"
      style={{ background: ink(22), fontSize: Math.round(size * 0.52), width: size, height: size }}
      aria-hidden
    >
      {bot?.emoji || bot?.name.slice(0, 1).toUpperCase() || '?'}
    </span>
  );
  if (face) {
    picture = (
      <span className="overflow-hidden squircle" style={{ width: size, height: size }} aria-hidden>
        <BotFace style={face.style} seed={face.seed} color={bot?.color ?? ''} size={size} />
      </span>
    );
  } else if (image) {
    picture = <img src={avatar} alt="" className="squircle object-cover" style={{ width: size, height: size }} />;
  }
  return (
    <span className="relative inline-grid shrink-0" style={{ width: size, height: size }}>
      {picture}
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
