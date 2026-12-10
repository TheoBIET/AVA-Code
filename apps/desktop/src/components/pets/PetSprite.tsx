import { PawPrint } from 'lucide-react';

import { ANIMS, FRAME_H, FRAME_W, type PetAnim, usePetSheet } from '@/lib/pets';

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
 * keeps the first frame. While the sheet loads, a quiet skeleton; if it cannot be read, a paw that says why.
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
  const { sheet, error } = usePetSheet(slug);
  const width = Math.round((size * FRAME_W) / FRAME_H);
  if (!sheet) {
    const box = { width, height: size };
    if (!error) {
      return (
        <span aria-hidden className={`block shrink-0 p-[12%] ${className}`} style={box}>
          <span className="block size-full animate-pulse rounded-[30%] bg-hover" />
        </span>
      );
    }
    return (
      <span
        role="img"
        aria-label={`${name ?? slug ?? 'Pet'}: ${error}`}
        title={`${name ?? slug ?? 'This pet'} cannot be drawn: ${error}`}
        className={`grid shrink-0 place-items-center text-faint ${className}`}
        style={box}
      >
        <PawPrint style={{ width: Math.max(10, size * 0.42), height: Math.max(10, size * 0.42) }} />
      </span>
    );
  }
  const { row, frames, ms } = ANIMS[anim];
  // The sheet scaled so one of its frames is `size` high; the keyframes read the frame's size on screen from these.
  const scale = size / sheet.frameH;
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
        backgroundImage: `url("${sheet.url}")`,
        backgroundSize: `${sheet.width * scale}px ${sheet.height * scale}px`,
        backgroundRepeat: 'no-repeat',
        backgroundPosition: `0 ${-row * size}px`,
        animation: paused ? 'none' : `pet-${NAMES[anim]} ${ms}ms steps(${frames}) infinite`,
      }}
    />
  );
}
