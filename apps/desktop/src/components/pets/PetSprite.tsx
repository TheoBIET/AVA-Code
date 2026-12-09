import { ANIMS, type PetAnim, usePetSprite } from '@/lib/pets';

const NAMES: Record<PetAnim, string> = {
  idle: 'idle',
  runningRight: 'running-right',
  runningLeft: 'running-left',
  waving: 'waving',
  jumping: 'jumping',
  failed: 'failed',
  waiting: 'waiting',
  running: 'running',
  review: 'review',
};

/**
 * A pet drawn from its Codex spritesheet: one frame, animated along the row of `anim` with CSS steps. Reduced motion
 * keeps the first frame. While the sheet loads, or when it cannot (offline), a squircle with the pet's initial.
 */
export function PetSprite({
  slug,
  name,
  anim = 'idle',
  size = 96,
  paused = false,
  className = '',
}: {
  slug: string | null;
  name?: string;
  anim?: PetAnim;
  /** Height in pixels; the frame is 192 by 208. */
  size?: number;
  /** Shows the first frame of the animation and does not move. */
  paused?: boolean;
  className?: string;
}) {
  const url = usePetSprite(slug);
  const width = Math.round((size * 192) / 208);
  if (!url) {
    return (
      <span
        aria-hidden
        className={`grid shrink-0 place-items-center bg-active squircle text-muted ${className}`}
        style={{ width: size * 0.8, height: size * 0.8, fontSize: size * 0.34 }}
      >
        {(name ?? slug ?? '?').slice(0, 1).toUpperCase()}
      </span>
    );
  }
  const { row, frames, ms } = ANIMS[anim];
  // The keyframes read the frame's size from these.
  const frame: Record<string, string> = { '--w': `${width}px`, '--h': `${size}px` };
  return (
    <span
      role="img"
      aria-label={name ?? slug ?? 'Pet'}
      className={`pet-sprite block shrink-0 ${className}`}
      style={{
        ...frame,
        width,
        height: size,
        backgroundImage: `url("${url}")`,
        backgroundSize: `${width * 8}px auto`,
        backgroundRepeat: 'no-repeat',
        backgroundPosition: `0 ${-row * size}px`,
        imageRendering: 'auto',
        animation: paused ? 'none' : `pet-${NAMES[anim]} ${ms}ms steps(${frames}) infinite`,
      }}
    />
  );
}
