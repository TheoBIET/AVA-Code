import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react';

import { useAppearance } from '@/lib/appearance';
import type { AvaRecipe } from '@/lib/appIcon';
import { type AvaExpression, KIT, avaRecipeOf, expressionEyes, partUrl } from '@/lib/avaIcon';
import { AVA_POINTER, eyeCenter } from '@/lib/avaRig';

import { useReducedMotion } from '../Motion';

/**
 * AVA alive: the user's AVA (Settings › Appearance › App icon) drawn from its layers and moved with
 * transforms only, so any recipe animates. The body, its accessories and the eyes share one group (it breathes, hops,
 * squashes and leans); the eyes ride on top of the body with moves of their own (blinks, glances, following the
 * pointer now and then). It falls asleep after a while without anything happening and wakes when you come near.
 *
 * - A click is a happy jump with a little reaction (a spin, a wiggle, hearts, stars); a double click jumps higher.
 *   Moving the pointer over it pets it.
 * - `mood` follows the agents for the companion: `thinking` while one works, `waiting` when one needs you (it hops
 *   to say so), `happy` when one is done, `sleep` for what is empty.
 * - A stage that carries it (`Roamer`) drives it through its handle: lifted, carried, dropped, landed, walking.
 * - Under reduced motion it stands still and only its face changes.
 *
 * Springs run in one animation frame loop that stops as soon as AVA is at rest; breathing is a CSS animation.
 */
export type AvaMood = 'idle' | 'thinking' | 'waiting' | 'happy' | 'sleep';

export type AvaRigHandle = {
  /** Picked up: it stretches and its eyes go wide. */
  lift: () => void;
  /** Carried at this speed, in pixels a second: it dangles and sways with it. */
  carry: (vx: number, vy: number) => void;
  /** Let go: still surprised while it falls. */
  drop: () => void;
  /** Touched the ground this hard (0 to 1): a squash, then it shakes it off. */
  land: (impact: number) => void;
  /** Walking toward `dir` (-1 left, 1 right) in little hops; 0 stops. */
  walk: (dir: number) => void;
  /** As a click: the keyboard's way to play with it. */
  poke: () => void;
};

type Particle = { id: number; kind: 'z' | 'heart' | 'star'; x: number; dx: number };

/** What floats up from AVA: z's while it sleeps, hearts when it is loved, stars when it is delighted. */
const PARTICLES: Record<Particle['kind'], { glyph: string; className: string }> = {
  z: { glyph: 'z', className: 'text-muted italic' },
  heart: { glyph: '♥', className: 'text-danger' },
  star: { glyph: '✦', className: 'text-warning' },
};

/** Gravity, in sizes a second squared: hops take the same time at any size. */
const GRAVITY = 30;

/** How long without anything happening before AVA dozes off, by default. */
const SLEEP_AFTER = 3 * 60_000;

const random = (min: number, max: number) => min + Math.random() * (max - min);
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function AvaRig({
  size,
  recipe: given,
  mood = 'idle',
  interactive = true,
  sleepAfter = SLEEP_AFTER,
  ignoreClick,
  label,
  className = '',
  ref,
}: {
  /** Its box, square, in pixels: AVA fills it, its feet near the bottom. */
  size: number;
  /** The AVA to draw; the user's own by default. */
  recipe?: AvaRecipe;
  mood?: AvaMood;
  /** Reacts to clicks, petting and the pointer coming near. */
  interactive?: boolean;
  /** Milliseconds without activity before it sleeps; 0 never. */
  sleepAfter?: number;
  /** A click that should not count (the end of a drag). */
  ignoreClick?: () => boolean;
  /** Read out by screen readers; without it AVA is decoration. */
  label?: string;
  className?: string;
  ref?: Ref<AvaRigHandle>;
}) {
  const [appearance] = useAppearance();
  const recipe = given ?? avaRecipeOf(appearance.appIcon);
  const kit = KIT;
  const reduced = useReducedMotion();

  const [expression, setExpression] = useState<AvaExpression | null>(null);
  const [asleep, setAsleep] = useState(mood === 'sleep');
  const [particles, setParticles] = useState<Particle[]>([]);
  const [origin, setOrigin] = useState<[number, number]>([0.5, 0.6]);

  const root = useRef<HTMLDivElement>(null);
  const motion = useRef<HTMLDivElement>(null);
  const eyes = useRef<HTMLDivElement>(null);
  const shadow = useRef<HTMLDivElement>(null);

  const face = asleep ? 'sleepy' : expression;
  const eyesId = (face && expressionEyes(kit, face)) || recipe.eyes;
  const bodyUrl = partUrl(recipe.body);
  const eyesUrl = partUrl(eyesId);
  const ownEyesUrl = partUrl(recipe.eyes);
  const accessoryUrls = recipe.accessories.flatMap((id) => {
    const url = partUrl(id);
    return url ? [url] : [];
  });
  // With no sleepy eyes in the kit, sleeping closes its own.
  const closedBySleep = asleep && !expressionEyes(kit, 'sleepy');

  // Blinks and glances pivot on the eyes' own middle, found in their picture.
  useEffect(() => {
    if (!ownEyesUrl) return undefined;
    let live = true;
    void eyeCenter(ownEyesUrl).then((center) => live && setOrigin(center));
    return () => {
      live = false;
    };
  }, [ownEyesUrl]);

  // The faces it may pull, decoded ahead so a change of face never flickers.
  useEffect(() => {
    for (const expressionName of ['happy', 'sleepy', 'surprised', 'heart', 'star'] as const) {
      const id = expressionEyes(kit, expressionName);
      const url = id ? partUrl(id) : undefined;
      if (url) new Image().src = url;
    }
  }, [kit]);

  // Everything that moves lives here, outside React: one loop writes the transforms while something is moving.
  const state = useRef({
    running: false,
    frame: 0,
    last: 0,
    // Height above the ground (px, up) and its speed.
    y: 0,
    vy: 0,
    // Squash (positive: flattened) and its speed; its rest is below 0 while held (stretched).
    q: 0,
    qv: 0,
    qRest: 0,
    // Lean in degrees, its speed and where it settles.
    r: 0,
    rv: 0,
    rRest: 0,
    // Eyes offset in px, their speed and target.
    ex: 0,
    ey: 0,
    evx: 0,
    evy: 0,
    tx: 0,
    ty: 0,
    blinkAt: -1,
    spinAt: -1,
    wiggleAt: -1,
    held: false,
    walking: 0,
    hopAt: -1,
    hopHeight: 0,
    // Pointer following: until when, and not again before.
    followUntil: 0,
    calmUntil: 0,
    lastActive: performance.now(),
    petting: 0,
    pettedAt: 0,
    visible: true,
  });
  const latest = useRef({ size, reduced, asleep, mood, interactive, closedBySleep, sleepAfter });
  latest.current = { size, reduced, asleep, mood, interactive, closedBySleep, sleepAfter };
  const timers = useRef(new Set<number>());
  const nextParticle = useRef(0);
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const id of pending) window.clearTimeout(id);
    };
  }, []);

  function later(ms: number, run: () => void) {
    const id = window.setTimeout(() => {
      timers.current.delete(id);
      run();
    }, ms);
    timers.current.add(id);
  }

  function emit(kind: Particle['kind'], count = 1) {
    if (latest.current.reduced) return;
    const fresh = Array.from({ length: count }, (_, i) => ({
      id: nextParticle.current++,
      kind,
      x: kind === 'z' ? 0.66 : random(0.3, 0.7),
      dx: kind === 'z' ? random(6, 14) : random(-14, 14) + (i - (count - 1) / 2) * 10,
    }));
    setParticles((list) => [...list.slice(-8), ...fresh]);
  }

  // Each new face replaces the one before; only the last one shown goes away on its own.
  const shown = useRef(0);
  function show(next: AvaExpression | null, ms = 0) {
    const mine = ++shown.current;
    setExpression(next);
    if (ms > 0) later(ms, () => mine === shown.current && setExpression(null));
  }

  function wiggle() {
    state.current.wiggleAt = performance.now();
    kick();
  }

  // The loop. -------------------------------------------------------------------------------------------------------

  function kick() {
    const s = state.current;
    if (s.running || latest.current.reduced) return;
    s.running = true;
    s.last = performance.now();
    s.frame = requestAnimationFrame(step);
  }

  function step(now: number) {
    const s = state.current;
    const S = latest.current.size;
    const dt = Math.min(0.034, (now - s.last) / 1000);
    s.last = now;
    const gravity = S * GRAVITY;

    // A hop waits out its crouch, then leaves the ground.
    if (s.hopAt >= 0 && now >= s.hopAt) {
      s.hopAt = -1;
      s.vy = Math.sqrt(2 * gravity * s.hopHeight);
      s.qv -= 5;
    }
    if (s.y > 0 || s.vy > 0) {
      s.vy -= gravity * dt;
      s.y += s.vy * dt;
      if (s.y <= 0) {
        const impact = clamp(-s.vy / (S * 9), 0, 1);
        s.y = 0;
        s.vy = 0;
        s.qv += 3 + impact * 9;
        if (s.walking && !s.held) hop(0.1, 40);
      }
    }
    // Springs: squash, lean, eyes.
    s.qv += (-(s.q - s.qRest) * 430 - s.qv * 15) * dt;
    s.q = clamp(s.q + s.qv * dt, -0.22, 0.32);
    s.rv += (-(s.r - s.rRest) * 170 - s.rv * 13) * dt;
    s.r += s.rv * dt;
    s.evx += (-(s.ex - s.tx) * 240 - s.evx * 22) * dt;
    s.evy += (-(s.ey - s.ty) * 240 - s.evy * 22) * dt;
    s.ex += s.evx * dt;
    s.ey += s.evy * dt;

    // Timed moves: a blink, a spin (it turns around), a wiggle.
    let lid = latest.current.closedBySleep ? 0.12 : 1;
    if (s.blinkAt >= 0) {
      const t = (now - s.blinkAt) / 170;
      if (t >= 1) s.blinkAt = -1;
      else lid = Math.min(lid, 1 - Math.sin(t * Math.PI) * 0.9);
    }
    let turn = 1;
    if (s.spinAt >= 0) {
      const t = (now - s.spinAt) / 620;
      if (t >= 1) s.spinAt = -1;
      else turn = Math.cos(t * Math.PI * 2);
    }
    let shake = 0;
    if (s.wiggleAt >= 0) {
      const t = (now - s.wiggleAt) / 640;
      if (t >= 1) s.wiggleAt = -1;
      else shake = Math.sin(t * Math.PI * 6) * 9 * (1 - t);
    }

    const sx = (1 + s.q * 0.55) * (Math.abs(turn) < 0.08 ? Math.sign(turn || 1) * 0.08 : turn);
    const sy = 1 - s.q;
    if (motion.current) {
      motion.current.style.transform = `translate3d(0, ${(-s.y).toFixed(2)}px, 0) rotate(${(s.r + shake).toFixed(2)}deg) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
    }
    if (eyes.current) {
      eyes.current.style.transform = `translate3d(${s.ex.toFixed(2)}px, ${s.ey.toFixed(2)}px, 0) scale(1, ${lid.toFixed(3)})`;
    }
    if (shadow.current) {
      const up = clamp(s.y / (S * 0.7), 0, 0.6);
      shadow.current.style.transform = `scale(${(1 - up + s.q * 0.3).toFixed(3)}, 1)`;
      shadow.current.style.opacity = (1 - up).toFixed(3);
    }

    const resting =
      s.y === 0 &&
      s.vy === 0 &&
      s.hopAt < 0 &&
      Math.abs(s.q - s.qRest) < 0.002 &&
      Math.abs(s.qv) < 0.01 &&
      Math.abs(s.r - s.rRest) < 0.05 &&
      Math.abs(s.rv) < 0.05 &&
      Math.abs(s.ex - s.tx) < 0.05 &&
      Math.abs(s.ey - s.ty) < 0.05 &&
      Math.abs(s.evx) + Math.abs(s.evy) < 0.05 &&
      s.blinkAt < 0 &&
      s.spinAt < 0 &&
      s.wiggleAt < 0 &&
      !s.held &&
      !s.walking;
    if (resting) {
      s.running = false;
      return;
    }
    s.frame = requestAnimationFrame(step);
  }

  /** A hop `height` times its size high, after a crouch of `crouch` ms. */
  function hop(height: number, crouch = 90) {
    const s = state.current;
    if (latest.current.reduced || s.held || s.hopAt >= 0) return;
    if (s.y > 0) {
      // In the air already: a second jump on top of the first.
      const S = latest.current.size;
      s.vy = Math.max(s.vy, 0) + Math.sqrt(2 * S * GRAVITY * height * S) * 0.8;
    } else {
      s.hopHeight = height * latest.current.size;
      s.hopAt = performance.now() + crouch;
      s.qv += 2.5;
    }
    kick();
  }

  function blink() {
    state.current.blinkAt = performance.now();
    kick();
  }

  function lookAt(x: number, y: number) {
    const reach = latest.current.size * 0.035;
    state.current.tx = clamp(x, -1, 1) * reach;
    state.current.ty = clamp(y, -1, 1) * reach * 0.8;
    kick();
  }

  function touch() {
    state.current.lastActive = performance.now();
  }

  function wake() {
    touch();
    if (!latest.current.asleep) return;
    setAsleep(false);
    const s = state.current;
    s.qv -= 4;
    lookAt(0, 0);
    later(220, blink);
  }

  function react(detail: number) {
    if (!latest.current.interactive) return;
    wake();
    if (detail >= 2) {
      hop(0.7, 60);
      state.current.spinAt = performance.now() + 120;
      show('star', 1400);
      emit('star', 3);
      return;
    }
    hop(0.34);
    const pick = Math.floor(Math.random() * 4);
    if (pick === 0) state.current.spinAt = performance.now() + 140;
    if (pick === 1) later(520, wiggle);
    if (pick === 2) {
      show('heart', 1400);
      emit('heart', 2);
    } else if (pick === 3) {
      show('star', 1300);
      emit('star', 3);
    } else show('happy', 1200);
  }

  useImperativeHandle(ref, () => ({
    lift() {
      const s = state.current;
      wake();
      s.held = true;
      s.hopAt = -1;
      s.y = 0;
      s.vy = 0;
      s.qRest = -0.1;
      s.qv -= 4;
      show('surprised');
      kick();
    },
    carry(vx) {
      const s = state.current;
      // It dangles: leans against where it is carried.
      s.rRest = clamp(-vx * 0.018, -24, 24);
      kick();
    },
    drop() {
      const s = state.current;
      s.held = false;
      s.qRest = -0.06;
      s.rRest = 0;
      kick();
    },
    land(impact) {
      const s = state.current;
      s.held = false;
      s.qRest = 0;
      s.rRest = 0;
      s.qv += 4 + impact * 12;
      kick();
      // Then it shakes it off.
      later(360 + impact * 200, () => {
        wiggle();
        show(impact > 0.55 ? 'star' : null, 900);
        later(700, blink);
      });
    },
    walk(dir) {
      const s = state.current;
      s.walking = dir;
      s.rRest = dir * 6;
      if (dir) hop(0.1, 40);
      else kick();
    },
    poke: () => react(1),
  }));

  // Living on its own: blinks, glances, a hop now and then, the agents' mood, sleep. ---------------------------------

  useEffect(() => {
    if (reduced) return undefined;
    const pending = timers.current;
    let blinkTimer = 0;
    let lookTimer = 0;
    let hopTimer = 0;
    const s = state.current;
    function scheduleBlink() {
      blinkTimer = window.setTimeout(
        () => {
          if (s.visible && !latest.current.asleep) {
            blink();
            if (Math.random() < 0.18) later(260, blink);
          }
          scheduleBlink();
        },
        random(2200, 6000),
      );
    }
    function scheduleLook() {
      lookTimer = window.setTimeout(
        () => {
          const now = performance.now();
          if (s.visible && !latest.current.asleep && now > s.followUntil) {
            const { mood: current } = latest.current;
            if (current === 'thinking') lookAt(Math.random() < 0.5 ? -0.8 : 0.8, -1);
            else if (Math.random() < 0.55) lookAt(random(-1, 1), random(-0.6, 0.8));
            else lookAt(0, 0);
          }
          scheduleLook();
        },
        random(2200, 5500),
      );
    }
    function scheduleHop() {
      const waiting = latest.current.mood === 'waiting';
      hopTimer = window.setTimeout(
        () => {
          if (s.visible && !latest.current.asleep && !s.held && !s.walking) {
            if (latest.current.mood === 'waiting') {
              hop(0.3);
              later(420, wiggle);
            } else if (latest.current.mood !== 'thinking') hop(Math.random() < 0.3 ? 0.22 : 0.12);
          }
          scheduleHop();
        },
        waiting ? random(2200, 3200) : random(9000, 20000),
      );
    }
    scheduleBlink();
    scheduleLook();
    scheduleHop();
    return () => {
      window.clearTimeout(blinkTimer);
      window.clearTimeout(lookTimer);
      window.clearTimeout(hopTimer);
      for (const id of pending) window.clearTimeout(id);
      pending.clear();
      cancelAnimationFrame(s.frame);
      s.running = false;
    };
  }, [reduced]);

  // The mood shows on its face; a change of mood is a little event of its own.
  useEffect(() => {
    if (mood === 'sleep') {
      setAsleep(true);
      return;
    }
    touch();
    setAsleep(false);
    if (mood === 'happy') {
      show('happy', 2200);
      hop(0.3);
    } else if (mood === 'thinking') {
      // Its own eyes, looking up as it thinks: the kits' focused eyes read as closed at this size.
      show(null);
      lookAt(0.6, -1);
    } else if (mood === 'waiting') {
      show(null);
      hop(0.3);
    } else show(null);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- a change of mood only, not of the functions it calls
  }, [mood]);

  // Sleep after a while without activity; the z's while it sleeps.
  useEffect(() => {
    const s = state.current;
    const doze = mood === 'sleep' ? 8000 : sleepAfter;
    if (!doze || mood === 'thinking' || mood === 'waiting') return undefined;
    const timer = window.setInterval(() => {
      if (!latest.current.asleep && !s.held && performance.now() - s.lastActive > doze) {
        setAsleep(true);
        lookAt(0, 0.4);
      }
    }, 2000);
    return () => window.clearInterval(timer);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- lookAt reads refs only
  }, [mood, sleepAfter]);

  useEffect(() => {
    if (!asleep || reduced) return undefined;
    const timer = window.setInterval(() => state.current.visible && emit('z'), 2100);
    return () => window.clearInterval(timer);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- emit reads refs only
  }, [asleep, reduced]);

  // The pointer: activity, waking up when it comes near, and the eyes that follow it now and then.
  useEffect(() => {
    if (reduced) return undefined;
    const s = state.current;
    const element = root.current;
    if (!element) return undefined;
    const seen = new IntersectionObserver(([entry]) => (s.visible = entry?.isIntersecting ?? true));
    seen.observe(element);
    let frame = 0;
    let pointer: [number, number] | null = null;
    function aim() {
      frame = 0;
      if (!element || !pointer || !s.visible) return;
      const rect = element.getBoundingClientRect();
      const S = rect.width || latest.current.size;
      const dx = pointer[0] - (rect.left + rect.width / 2);
      const dy = pointer[1] - (rect.top + rect.height * 0.55);
      const distance = Math.hypot(dx, dy) || 1;
      const now = performance.now();
      const near = distance < S * 1.4;
      if (latest.current.asleep) {
        if (near && latest.current.interactive) wake();
        return;
      }
      if (now > s.followUntil && now > s.calmUntil && (near || Math.random() < 0.02)) {
        s.followUntil = now + random(2500, 6000);
        s.calmUntil = s.followUntil + random(3000, 8000);
      }
      if (now < s.followUntil || near) {
        const pull = Math.min(1, distance / (S * 2));
        lookAt((dx / distance) * pull, (dy / distance) * pull);
      }
    }
    function at(x: number, y: number) {
      touch();
      pointer = [x, y];
      if (!frame) frame = requestAnimationFrame(aim);
    }
    const move = (event: PointerEvent) => at(event.clientX, event.clientY);
    // From the desktop companion's window, which sees the cursor only through the app.
    const relayed = (event: Event) => {
      if (event instanceof CustomEvent && Array.isArray(event.detail))
        at(Number(event.detail[0]), Number(event.detail[1]));
    };
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener(AVA_POINTER, relayed);
    window.addEventListener('keydown', touch);
    return () => {
      seen.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener(AVA_POINTER, relayed);
      window.removeEventListener('keydown', touch);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the handlers read refs only
  }, [reduced]);

  if (!bodyUrl) return <div aria-hidden="true" className={className} style={{ width: size, height: size }} />;

  const img = 'pointer-events-none absolute inset-0 size-full max-w-none select-none';
  return (
    <div
      ref={root}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={`relative shrink-0 ${className}`}
      style={{ width: size, height: size }}
      onPointerEnter={() => interactive && wake()}
      onPointerMove={(event) => {
        if (!interactive || reduced || event.buttons) return;
        // Petting: the pointer stroking it back and forth.
        const s = state.current;
        const now = performance.now();
        s.petting =
          Math.max(0, s.petting - (now - s.pettedAt) * 0.4) + Math.abs(event.movementX) + Math.abs(event.movementY);
        s.pettedAt = now;
        if (s.petting > size * 2.2) {
          s.petting = 0;
          show('happy', 1500);
          s.qv += 2;
          kick();
          emit('heart');
        }
      }}
      onClick={(event) => {
        if (ignoreClick?.()) return;
        react(event.detail);
      }}
    >
      <div
        ref={shadow}
        aria-hidden="true"
        className="absolute inset-x-[22%] bottom-[5%] h-[7%] rounded-[50%]"
        style={{ background: 'radial-gradient(closest-side, rgb(0 0 0 / 0.2), transparent)' }}
      />
      <div
        ref={motion}
        data-ava-part="body"
        className="absolute inset-0 will-change-transform"
        style={{ transformOrigin: '50% 89%' }}
      >
        <div className={`absolute inset-0 ${reduced ? '' : 'ava-breathe'}`} data-asleep={asleep || undefined}>
          <img src={bodyUrl} alt="" draggable={false} className={img} />
          {eyesUrl && (
            <div
              ref={eyes}
              data-ava-part="eyes"
              className="absolute inset-0"
              style={{
                transformOrigin: `${origin[0] * 100}% ${origin[1] * 100}%`,
                transform: closedBySleep ? 'scale(1, 0.12)' : undefined,
              }}
            >
              <img src={eyesUrl} alt="" draggable={false} className={img} />
            </div>
          )}
          {accessoryUrls.map((url) => (
            <img key={url} src={url} alt="" draggable={false} className={img} />
          ))}
        </div>
      </div>
      {particles.map((p) => (
        <span
          key={p.id}
          aria-hidden="true"
          className={`ava-float pointer-events-none absolute top-[8%] leading-none font-semibold ${PARTICLES[p.kind].className}`}
          style={{
            left: `${p.x * 100}%`,
            fontSize: Math.max(9, size * (p.kind === 'z' ? 0.16 : 0.14)),
            '--ava-dx': `${p.dx}px`,
            '--ava-rise': `${size * 0.45}px`,
          }}
          onAnimationEnd={() => setParticles((list) => list.filter((q) => q.id !== p.id))}
        >
          {PARTICLES[p.kind].glyph}
        </span>
      ))}
    </div>
  );
}
