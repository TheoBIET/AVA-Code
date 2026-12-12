import { type MouseEvent, useEffect, useRef, useState } from 'react';

import { AVA_COMPANION, type PetAnim } from '@/lib/pets';

import { useReducedMotion } from '../Motion';
import { PetSprite } from '../pets/PetSprite';
import { type AvaMood, AvaRig, type AvaRigHandle } from './AvaRig';
import { type Box, useCarry } from './carry';

/** The companion: AVA (`AVA_COMPANION`), or a pet by its slug and name. */
export type Character = { slug: string; name: string };

/** The agents' mood, as AVA shows it: thinking while one works, hopping when one needs you, happy when one is done. */
export function avaMood(anim: PetAnim): AvaMood {
  if (anim === 'running') return 'thinking';
  if (anim === 'waiting') return 'waiting';
  if (anim === 'review') return 'happy';
  return 'idle';
}

/**
 * The companion on a stage it can be carried around: AVA alive, or a pet. It stands on the stage's ground, can be
 * picked up and dropped (`useCarry`), walks a few steps now and then (`wander`), and shows the agents' mood. The stage
 * is laid over what it lives on and lets the pointer through, except on the companion.
 */
export function Roamer({
  character,
  mood,
  size,
  stageClassName,
  ground,
  start,
  storeKey,
  wander = false,
  sleepAfter,
  avaScale = 0.8,
  label,
  onContextMenu,
  onPlace,
}: {
  character: Character;
  mood: PetAnim;
  size: number;
  /** The stage: where it is laid and its size (`fixed inset-0`, `absolute inset-0`). */
  stageClassName: string;
  ground: (stage: HTMLElement) => number;
  start: (stage: HTMLElement, room: number) => number;
  storeKey: string;
  wander?: boolean;
  sleepAfter?: number;
  /** AVA's height, from `size`: a pet's frame leaves room around the pet, AVA fills its box, so less looks the same. */
  avaScale?: number;
  label: string;
  onContextMenu?: (event: MouseEvent<HTMLElement>) => void;
  onPlace?: (box: Box, held: boolean) => void;
}) {
  const reduced = useReducedMotion();
  const rig = useRef<AvaRigHandle>(null);
  const [walking, setWalking] = useState(0);
  const [waving, setWaving] = useState(false);
  const wave = useRef(0);
  useEffect(() => () => window.clearTimeout(wave.current), []);
  const ava = character.slug === AVA_COMPANION;
  const height = ava ? Math.round(size * avaScale) : size;
  const width = ava ? height : Math.round((size * 192) / 208);
  const carry = useCarry({
    width,
    height,
    ground,
    start,
    storeKey,
    wander,
    reduced,
    events: {
      lift: () => rig.current?.lift(),
      carry: (vx, vy) => rig.current?.carry(vx, vy),
      drop: () => rig.current?.drop(),
      land: (impact) => rig.current?.land(impact),
      walk: (dir) => {
        rig.current?.walk(dir);
        setWalking(dir);
      },
      place: onPlace,
    },
  });

  let anim: PetAnim = mood;
  if (walking) anim = walking > 0 ? 'runningRight' : 'runningLeft';
  if (carry.held) anim = 'jumping';
  if (waving) anim = 'waving';

  return (
    <div ref={carry.stageRef} className={`pointer-events-none ${stageClassName}`}>
      {/* AVA itself is the control (a pet is a button inside): Enter or Space plays with it as a click does. */}
      {/* Not a handle for Home's blocks: pressing it picks it up. */}
      <div
        ref={carry.bodyRef}
        data-no-drag
        role={ava ? 'button' : undefined}
        tabIndex={ava ? 0 : undefined}
        aria-label={ava ? label : undefined}
        className="pointer-events-auto absolute top-0 left-0 touch-none rounded-lg will-change-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        style={{ width, height }}
        {...carry.handlers}
        onContextMenu={onContextMenu}
        onKeyDown={(event) => {
          if (!ava || (event.key !== 'Enter' && event.key !== ' ')) return;
          event.preventDefault();
          rig.current?.poke();
        }}
      >
        {ava ? (
          <AvaRig
            ref={rig}
            size={height}
            mood={avaMood(mood)}
            sleepAfter={sleepAfter}
            ignoreClick={carry.dropped}
            className="cursor-grab active:cursor-grabbing"
          />
        ) : (
          <button
            type="button"
            aria-label={label}
            onClick={() => {
              if (carry.dropped()) return;
              setWaving(true);
              window.clearTimeout(wave.current);
              wave.current = window.setTimeout(() => setWaving(false), 1100);
            }}
            className="block cursor-grab rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:cursor-grabbing"
            style={{ filter: 'drop-shadow(0 4px 6px rgb(0 0 0 / 0.18))' }}
          >
            <PetSprite slug={character.slug} name={character.name} anim={anim} size={size} />
          </button>
        )}
      </div>
    </div>
  );
}
