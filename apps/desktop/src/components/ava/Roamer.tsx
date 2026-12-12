import { type MouseEvent, useEffect, useRef, useState } from 'react';

import type { AvaLook } from '@/lib/api';
import type { AvaState } from '@/lib/avaState';

import { useReducedMotion } from '../Motion';
import { AvaRig, type AvaRigHandle } from './AvaRig';
import { type Box, useCarry } from './carry';

/**
 * The companion on a stage it can be carried around: AVA alive. It stands on the stage's ground, can be picked up and
 * dropped (`useCarry`), walks a few steps now and then and sits down for a while (`wander`), and shows the agents' mood.
 * The stage is laid over what it lives on and lets the pointer through, except on the companion.
 */
export function Roamer({
  look,
  state,
  size,
  stageClassName,
  ground,
  start,
  storeKey,
  wander = false,
  sleepAfter,
  label,
  onContextMenu,
  onPlace,
}: {
  /** The AVA to draw; the app icon's when unset. */
  look?: AvaLook;
  state: AvaState;
  size: number;
  /** The stage: where it is laid and its size (`fixed inset-0`, `absolute inset-0`). */
  stageClassName: string;
  ground: (stage: HTMLElement) => number;
  start: (stage: HTMLElement, room: number) => number;
  storeKey: string;
  wander?: boolean;
  sleepAfter?: number;
  label: string;
  onContextMenu?: (event: MouseEvent<HTMLElement>) => void;
  onPlace?: (box: Box, held: boolean) => void;
}) {
  const reduced = useReducedMotion();
  const rig = useRef<AvaRigHandle>(null);
  const [walking, setWalking] = useState(0);
  const carry = useCarry({
    width: size,
    height: size,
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
      walk: setWalking,
      place: onPlace,
    },
  });

  // Now and then it sits for a while, when the agents have nothing for it to do.
  useEffect(() => {
    if (!wander || reduced || state !== 'idle') return undefined;
    let up = 0;
    const handle = rig.current;
    const sit = window.setInterval(
      () => {
        if (document.hidden || walking !== 0 || Math.random() < 0.4) return;
        rig.current?.sit(true);
        up = window.setTimeout(() => rig.current?.sit(false), 9000 + Math.random() * 9000);
      },
      45_000 + Math.random() * 30_000,
    );
    return () => {
      window.clearInterval(sit);
      window.clearTimeout(up);
      handle?.sit(false);
    };
  }, [wander, reduced, state, walking]);

  let shown = state;
  if (walking) shown = walking > 0 ? 'walkRight' : 'walkLeft';

  return (
    <div ref={carry.stageRef} className={`pointer-events-none ${stageClassName}`}>
      {/* AVA itself is the control: Enter or Space plays with it as a click does. */}
      {/* Not a handle for Home's blocks: pressing it picks it up. */}
      <div
        ref={carry.bodyRef}
        data-no-drag
        role="button"
        tabIndex={0}
        aria-label={label}
        className="pointer-events-auto absolute top-0 left-0 touch-none rounded-lg will-change-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        style={{ width: size, height: size }}
        {...carry.handlers}
        onContextMenu={onContextMenu}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          rig.current?.poke();
        }}
      >
        <AvaRig
          ref={rig}
          recipe={look}
          size={size}
          state={shown}
          sleepAfter={sleepAfter}
          ignoreClick={carry.dropped}
          className="cursor-grab active:cursor-grabbing"
        />
      </div>
    </div>
  );
}
