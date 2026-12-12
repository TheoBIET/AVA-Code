import type { AnimationItem } from 'lottie-web';
import { useEffect, useRef } from 'react';

import { useReducedMotion } from './Motion';

/**
 * AVA, the app's mascot, alive: a Lottie animation from `assets/ava` (made by `scripts/ava-lottie.mjs` from the
 * designer's drawing). The player and the animation load on first use. Its glow is drawn behind it here, in CSS.
 *
 * - `idle` breathes, sways its tail and blinks; `look` glances around; `happy` hops once; `thinking` looks up while
 *   an agent works; `sleep` dozes, for what is empty or waiting.
 * - `follow`: the eyes follow the pointer a little.
 * - Under reduced motion it is a still frame and the eyes stay put.
 */
export type AvaAnimation = 'idle' | 'look' | 'happy' | 'thinking' | 'sleep';

const ANIMATIONS: Record<AvaAnimation, () => Promise<{ default: unknown }>> = {
  idle: () => import('@/assets/ava/idle.json'),
  look: () => import('@/assets/ava/look.json'),
  happy: () => import('@/assets/ava/happy.json'),
  thinking: () => import('@/assets/ava/thinking.json'),
  sleep: () => import('@/assets/ava/sleep.json'),
};

/** How far the eyes go toward the pointer, in the animation's units (its frame is 400 wide). */
const REACH = 10;

export function AvaBot({
  animation = 'idle',
  size = 48,
  follow = false,
  label,
  className = '',
}: {
  animation?: AvaAnimation;
  size?: number;
  follow?: boolean;
  /** Read out by screen readers; without it AVA is decoration. */
  label?: string;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const container = player.current;
    if (!container) return undefined;
    let anim: AnimationItem | undefined;
    let gone = false;
    let seen: IntersectionObserver | undefined;
    void Promise.all([import('lottie-web/build/player/lottie_light'), ANIMATIONS[animation]()]).then(
      ([{ default: lottie }, data]) => {
        if (gone) return;
        anim = lottie.loadAnimation({
          container,
          renderer: 'svg',
          loop: animation !== 'happy',
          autoplay: !reduced,
          // The player writes into the data it is given; each one gets its own copy.
          animationData: structuredClone(data.default),
          rendererSettings: { preserveAspectRatio: 'xMidYMid meet' },
        });
        if (reduced) {
          anim.goToAndStop(0, true);
          return;
        }
        // Off screen, it rests.
        seen = new IntersectionObserver(([entry]) => {
          if (entry?.isIntersecting) anim?.play();
          else anim?.pause();
        });
        seen.observe(container);
      },
    );
    return () => {
      gone = true;
      seen?.disconnect();
      anim?.destroy();
    };
  }, [animation, reduced]);

  useEffect(() => {
    const element = box.current;
    if (!follow || reduced || !element) return undefined;
    let frame = 0;
    let pointer: [number, number] | null = null;
    function aim() {
      frame = 0;
      if (!element || !pointer) return;
      const rect = element.getBoundingClientRect();
      const dx = pointer[0] - (rect.left + rect.width / 2);
      const dy = pointer[1] - (rect.top + rect.height * 0.55);
      const distance = Math.hypot(dx, dy) || 1;
      // Full reach once the pointer is a few heads away, less when it is close.
      const pull = Math.min(1, distance / (rect.width * 3)) * REACH;
      element.style.setProperty('--ava-eye-x', `${((dx / distance) * pull).toFixed(2)}px`);
      element.style.setProperty('--ava-eye-y', `${((dy / distance) * pull * 0.8).toFixed(2)}px`);
    }
    function move(event: PointerEvent) {
      pointer = [event.clientX, event.clientY];
      if (!frame) frame = requestAnimationFrame(aim);
    }
    function leave() {
      element?.style.removeProperty('--ava-eye-x');
      element?.style.removeProperty('--ava-eye-y');
    }
    window.addEventListener('pointermove', move, { passive: true });
    document.documentElement.addEventListener('pointerleave', leave);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      document.documentElement.removeEventListener('pointerleave', leave);
      leave();
    };
  }, [follow, reduced]);

  return (
    <div
      ref={box}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={`ava-bot relative shrink-0 ${className}`}
      style={{ width: size, height: size, '--ava-size': `${size}px` }}
    >
      <div ref={player} className="relative size-full" />
    </div>
  );
}
