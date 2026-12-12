import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Where the companion is in its stage, in page pixels. */
export type Box = { x: number; y: number; width: number; height: number };

/** What happens to what is carried, for it to show: the rig squashes on landing, a pet runs while it walks. */
export type CarryEvents = {
  lift?: () => void;
  carry?: (vx: number, vy: number) => void;
  drop?: () => void;
  land?: (impact: number) => void;
  walk?: (dir: number) => void;
  /** Each time it moves, and when it is pressed or let go: where it is, and whether it is held. */
  place?: (box: Box, held: boolean) => void;
};

type Mode = 'rest' | 'held' | 'fall' | 'walk';

/** Pixels a second squared: a drop from the top of a screen takes about a second. */
const GRAVITY = 2600;
const random = (min: number, max: number) => min + Math.random() * (max - min);
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function savedX(key: string): number | null {
  try {
    const spot: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof spot !== 'object' || spot === null) return null;
    const x: unknown = Reflect.get(spot, 'x');
    return typeof x === 'number' && x >= 0 && x <= 1 ? x : null;
  } catch {
    return null;
  }
}

/**
 * Something that lives on the ground of a stage (the desktop, AVA's window, a block of Home) and can be picked up:
 * pressed and dragged, it follows the pointer, inside the stage; let go, it falls with gravity (thrown if the pointer
 * was moving), bounces once off a hard landing and rests on the ground where it fell, kept on this Mac (`storeKey`,
 * as a fraction of the stage's width). With `wander`, it walks a few steps now and then. Positions are transforms,
 * written each frame only while it moves.
 */
export function useCarry({
  width,
  height,
  ground,
  start,
  storeKey,
  wander,
  reduced,
  events,
}: {
  width: number;
  height: number;
  /** The ground line in the stage, from its top. */
  ground: (stage: HTMLElement) => number;
  /** Where it stands when nothing is saved, from the stage's left; `room` is the width it can move in. */
  start: (stage: HTMLElement, room: number) => number;
  storeKey: string;
  wander: boolean;
  reduced: boolean;
  events: CarryEvents;
}) {
  const [stage, stageRef] = useState<HTMLElement | null>(null);
  const [body, bodyRef] = useState<HTMLElement | null>(null);
  const [held, setHeld] = useState(false);
  const latest = useRef({ width, height, ground, start, storeKey, reduced, events });
  latest.current = { width, height, ground, start, storeKey, reduced, events };
  const s = useRef<{
    x: number;
    y: number;
    vx: number;
    vy: number;
    mode: Mode;
    dir: number;
    target: number;
    bounced: boolean;
    frame: number;
    last: number;
    grip: { x: number; y: number; dx: number; dy: number; moved: boolean } | null;
    lastX: number;
    lastY: number;
    dropped: boolean;
  }>({
    x: Number.NaN,
    y: 0,
    vx: 0,
    vy: 0,
    mode: 'rest',
    dir: 0,
    target: 0,
    bounced: false,
    frame: 0,
    last: 0,
    // While held: the pointer's grip on it (its speed, smoothed, is vx and vy).
    grip: null,
    lastX: 0,
    lastY: 0,
    dropped: false,
  });

  function room() {
    const { width: w, height: h, ground: groundOf } = latest.current;
    const area = stage?.getBoundingClientRect();
    const maxX = Math.max(0, (area?.width ?? w) - w);
    const floor = stage ? Math.max(0, groundOf(stage) - h) : 0;
    return { maxX, floor, left: area?.left ?? 0, top: area?.top ?? 0 };
  }

  function box(): Box {
    const { width: w, height: h } = latest.current;
    return { x: s.current.x, y: s.current.y, width: w, height: h };
  }

  function write() {
    const c = s.current;
    if (body) body.style.transform = `translate3d(${c.x.toFixed(1)}px, ${c.y.toFixed(1)}px, 0)`;
    latest.current.events.place?.(box(), c.mode === 'held' || c.grip !== null);
  }

  function save() {
    const { maxX } = room();
    localStorage.setItem(latest.current.storeKey, JSON.stringify({ x: maxX > 0 ? s.current.x / maxX : 1 }));
  }

  function kick() {
    const c = s.current;
    if (c.frame) return;
    c.last = performance.now();
    c.frame = requestAnimationFrame(step);
  }

  function step(now: number) {
    const c = s.current;
    const dt = Math.min(0.034, (now - c.last) / 1000);
    c.last = now;
    c.frame = 0;
    const { maxX, floor } = room();
    const { events: on } = latest.current;
    if (c.mode === 'held') {
      // Its speed, from how far the pointer took it since the last frame; it fades when the pointer stops.
      if (dt > 0) {
        c.vx += ((c.x - c.lastX) / dt - c.vx) * 0.35;
        c.vy += ((c.y - c.lastY) / dt - c.vy) * 0.35;
      }
      c.lastX = c.x;
      c.lastY = c.y;
      on.carry?.(c.vx, c.vy);
    } else if (c.mode === 'fall') {
      c.vy += GRAVITY * dt;
      c.vx *= 1 - 0.5 * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      if (c.x < 0 || c.x > maxX) {
        c.x = clamp(c.x, 0, maxX);
        c.vx = -c.vx * 0.4;
      }
      if (c.y < 0) {
        c.y = 0;
        c.vy = Math.abs(c.vy) * 0.3;
      }
      if (c.y >= floor) {
        c.y = floor;
        if (!c.bounced) on.land?.(clamp(c.vy / 2200, 0, 1));
        if (!c.bounced && c.vy > 650) {
          c.bounced = true;
          c.vy = -c.vy * 0.22;
          c.vx *= 0.5;
        } else {
          c.vx = 0;
          c.vy = 0;
          c.mode = 'rest';
          save();
        }
      }
    } else if (c.mode === 'walk') {
      c.x += c.dir * latest.current.width * 0.9 * dt;
      const there = c.dir > 0 ? c.x >= c.target : c.x <= c.target;
      if (there || c.x <= 0 || c.x >= maxX) {
        c.x = clamp(c.x, 0, maxX);
        c.mode = 'rest';
        c.dir = 0;
        on.walk?.(0);
        save();
      }
    }
    write();
    if (c.mode !== 'rest') kick();
  }

  // On the ground where it was left, before it is first painted, and kept inside when the stage changes size.
  useLayoutEffect(() => {
    if (!stage || !body) return undefined;
    function place() {
      const c = s.current;
      if (!stage || c.mode === 'held' || c.mode === 'fall') return;
      const { maxX, floor } = room();
      if (Number.isNaN(c.x)) {
        const saved = savedX(latest.current.storeKey);
        c.x = saved === null ? latest.current.start(stage, maxX) : saved * maxX;
      }
      c.x = clamp(c.x, 0, maxX);
      c.y = floor;
      write();
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(stage);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- room and write read refs and the two elements
  }, [stage, body, width, height]);

  useEffect(() => () => cancelAnimationFrame(s.current.frame), []);

  // A few steps now and then, never off the stage.
  useEffect(() => {
    if (!wander || reduced) return undefined;
    let timer = 0;
    function plan() {
      timer = window.setTimeout(
        () => {
          const c = s.current;
          if (c.mode === 'rest' && !document.hidden) {
            const { maxX } = room();
            const w = latest.current.width;
            let dir = Math.random() < 0.5 ? -1 : 1;
            if (c.x + dir * w < 0 || c.x + dir * w > maxX) dir = -dir;
            const target = clamp(c.x + dir * random(w * 0.6, w * 2.2), 0, maxX);
            if (Math.abs(target - c.x) > w * 0.3) {
              c.mode = 'walk';
              c.dir = dir;
              c.target = target;
              latest.current.events.walk?.(dir);
              kick();
            }
          }
          plan();
        },
        random(25_000, 60_000),
      );
    }
    plan();
    return () => window.clearTimeout(timer);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- room and kick read refs only
  }, [wander, reduced, stage]);

  function release() {
    const c = s.current;
    const grip = c.grip;
    c.grip = null;
    if (!grip?.moved) {
      write();
      return;
    }
    c.dropped = true;
    setHeld(false);
    latest.current.events.drop?.();
    if (latest.current.reduced) {
      c.mode = 'rest';
      c.y = room().floor;
      write();
      save();
      latest.current.events.land?.(0);
      return;
    }
    c.mode = 'fall';
    c.bounced = false;
    c.vx = clamp(c.vx, -2400, 2400);
    c.vy = clamp(c.vy, -2400, 2400);
    kick();
  }

  const handlers = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      const c = s.current;
      const { left, top } = room();
      c.grip = {
        x: event.clientX,
        y: event.clientY,
        dx: event.clientX - left - c.x,
        dy: event.clientY - top - c.y,
        moved: false,
      };
      c.dropped = false;
      // Held from the start, so a quick flick that leaves it at once still carries it.
      event.currentTarget.setPointerCapture(event.pointerId);
      write();
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const c = s.current;
      const grip = c.grip;
      if (!grip || (event.buttons & 1) === 0) return;
      if (!grip.moved && Math.hypot(event.clientX - grip.x, event.clientY - grip.y) <= 4) return;
      const { maxX, floor, left, top } = room();
      if (!grip.moved) {
        grip.moved = true;
        if (c.mode === 'walk') latest.current.events.walk?.(0);
        c.mode = 'held';
        c.dir = 0;
        c.vx = 0;
        c.vy = 0;
        c.lastX = c.x;
        c.lastY = c.y;
        setHeld(true);
        latest.current.events.lift?.();
      }
      c.x = clamp(event.clientX - left - grip.dx, 0, maxX);
      c.y = clamp(event.clientY - top - grip.dy, 0, floor);
      write();
      kick();
    },
    onPointerUp: release,
    onPointerCancel: release,
  };

  return {
    stageRef,
    bodyRef,
    handlers,
    held,
    /** The click that ends a drag: it does nothing else. */
    dropped: () => {
      const was = s.current.dropped;
      s.current.dropped = false;
      return was;
    },
    /** Back where it starts, on the ground. */
    reset: () => {
      const c = s.current;
      if (!stage || c.mode === 'held') return;
      const { maxX, floor } = room();
      c.mode = 'rest';
      c.x = latest.current.start(stage, maxX);
      c.y = floor;
      localStorage.removeItem(latest.current.storeKey);
      write();
    },
  };
}
