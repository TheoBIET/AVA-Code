import { createContext, type ReactNode, use } from 'react';

import { BotFace, defaultFace, EMOJI_AVATAR, parseFace } from './botFaces';
import { inkFor } from './colors';
import { type AvaActivity, type BotLook, type Presence, PRESENCE_DOT, PRESENCE_LABEL } from './types';

/**
 * How the app draws a bot's AVA (its kit lives in the app, not here): given the bot, the size of its tile and what it
 * is doing. Without
 * one (the console) a bot shows its drawn face.
 */
export const BotAvaContext = createContext<((bot: BotLook, size: number, activity: AvaActivity) => ReactNode) | null>(
  null,
);

/** What a presence says it is doing, for an AVA to show. */
function activityOf(presence: Presence | 'disabled' | undefined): AvaActivity {
  if (presence === 'working' || presence === 'waiting') return presence;
  return 'idle';
}

/**
 * A bot on a squircle: its AVA (drawn by the app, on its colour), its picture, or where the app draws no AVA (the
 * console) its drawn face or its emoji; and its state as a dot when given.
 */
export function BotAvatar({
  bot,
  size = 28,
  presence,
  activity,
}: {
  bot: BotLook | null;
  size?: number;
  presence?: Presence | 'disabled';
  /** What it is doing, for its AVA to show; taken from `presence` when not given. */
  activity?: AvaActivity;
}) {
  const avaOf = use(BotAvaContext);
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
  if (bot && avaOf && !image) {
    picture = (
      <span
        className="grid place-items-center squircle"
        style={{ background: ink(22), width: size, height: size }}
        aria-hidden
      >
        {avaOf(bot, size, activity ?? activityOf(presence))}
      </span>
    );
  } else if (face) {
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
