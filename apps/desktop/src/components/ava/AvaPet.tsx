import type { AvaLook } from '@/lib/api';
import { useAppearance } from '@/lib/appearance';
import { KIT, avaRecipeOf, expressionEyes, partUrl } from '@/lib/avaIcon';
import type { AvaState } from '@/lib/avaState';

import { AvaRig, type AvaRigHandle } from './AvaRig';

/** Under this size an AVA is a still mark: there is no room to see it move. */
const ANIMATED_FROM = 40;

/** The faces a still mark takes from its state. */
const FACES: Partial<Record<AvaState, Parameters<typeof expressionEyes>[1]>> = {
  walkLeft: 'lookLeft',
  jump: 'happy',
  wave: 'happy',
  happy: 'happy',
  sad: 'sleepyHalf',
  crying: 'crying',
  coding: 'focused',
  reading: 'sleepyHalf',
  thinking: 'lookUp',
  review: 'star',
  failed: 'dizzy',
  sleeping: 'sleepy',
  celebrating: 'starry',
};

/**
 * An AVA, wherever one stands for an agent, a bot or the companion: the recipe (its own parts, or the app icon's
 * AVA when none is given), what it is doing and how big. With room it is the animated rig; small, a still mark that
 * still shows the state on its face.
 */
export function AvaPet({
  look,
  state = 'idle',
  size,
  animate = size >= ANIMATED_FROM,
  interactive = false,
  label,
  className = '',
  ref,
}: {
  look?: AvaLook;
  state?: AvaState;
  size: number;
  /** The rig (it moves), or a still mark. */
  animate?: boolean;
  interactive?: boolean;
  label?: string;
  className?: string;
  ref?: React.Ref<AvaRigHandle>;
}) {
  const [appearance] = useAppearance();
  const own = look ?? avaRecipeOf(appearance.appIcon);
  if (animate) {
    return (
      <AvaRig
        ref={ref}
        recipe={own}
        state={state}
        size={size}
        interactive={interactive}
        sleepAfter={interactive ? undefined : 0}
        label={label}
        className={className}
      />
    );
  }
  const face = FACES[state];
  const eyes = (face && expressionEyes(KIT, face)) ?? own.eyes;
  const urls = [own.body, eyes, ...own.accessories].flatMap((id) => partUrl(id) ?? []);
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={`relative inline-block shrink-0 ${className}`}
      style={{ width: size, height: size }}
    >
      {urls.map((url) => (
        <img
          key={url}
          src={url}
          alt=""
          draggable={false}
          className="pointer-events-none absolute inset-0 size-full max-w-none select-none"
        />
      ))}
    </span>
  );
}
