import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { type CSSProperties, type PointerEvent, useEffect, useRef, useState } from 'react';

import { api, logFailure } from '@/lib/api';
import { setSetting } from '@/lib/appearance';
import { useCompanionTime } from '@/lib/companionTime';
import { native } from '@/lib/native';
import {
  COMPANION_ACTION,
  COMPANION_ENABLED_KEY,
  COMPANION_READY,
  COMPANION_VIEW,
  COMPANION_WINDOW,
  type CompanionAction,
  type CompanionView,
  companionMood,
  petName,
  type PetAnim,
  useCompanion,
  useCompanionSettings,
  useInstalledPets,
} from '@/lib/pets';
import { useSessionStates } from '@/lib/sessionActivity';
import { useMemberStates } from '@/lib/workforce';

import { useOverlay } from '../Overlay';
import { PetSprite } from './PetSprite';

/**
 * The companion: it mirrors what the agents do (running while one works, waiting when one needs you), jumps when
 * hovered, waves when clicked. By default it lives in AVA's window, bottom right above the status bar, and stays where
 * it is dragged in it (a double-click puts it back); with `companion.roam` on, the app puts it on the desktop instead,
 * in a window of its own (`CompanionWindow`) this sends what to show. Its time with you is counted while it shows.
 */
export function CompanionOverlay({ onOpenSettings }: { onOpenSettings: () => void }) {
  const companion = useCompanion();
  const { enabled, size, roam } = useCompanionSettings();
  const { pets } = useInstalledPets();
  const members = useMemberStates();
  const sessions = useSessionStates();
  const { openMenu } = useOverlay();
  const [hover, setHover] = useState(false);
  const [waving, setWaving] = useState(false);
  const wave = useRef(0);
  const opening = useRef(0);
  const spot = usePetSpot();
  const slug = companion?.pet ?? null;
  const visible = enabled && slug !== null;
  // Only the app has a desktop to roam; a browser keeps the pet in the page.
  const desktop = native && roam;
  useCompanionTime(slug, visible);
  useEffect(
    () => () => {
      window.clearTimeout(wave.current);
      window.clearTimeout(opening.current);
    },
    [],
  );

  const name = slug ? petName(pets, slug) : '';
  const mood = companionMood(members, sessions);
  useDesktopPet(visible && desktop && slug ? { slug, name, anim: mood, size } : null, onOpenSettings);
  if (desktop || !visible || !slug) return null;

  let anim: PetAnim = mood;
  if (hover || spot.dragging) anim = 'jumping';
  if (waving) anim = 'waving';

  return (
    <div
      ref={spot.ref}
      className={spot.style ? 'fixed z-40' : 'fixed right-4 bottom-10 z-40'}
      style={spot.style}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button
        type="button"
        aria-label={`${name}, your companion. Open its settings`}
        {...spot.handlers}
        onClick={(e) => {
          if (spot.dropped()) return;
          setWaving(true);
          window.clearTimeout(wave.current);
          wave.current = window.setTimeout(() => setWaving(false), 1100);
          // A second click may follow, to put it back in its corner: the settings wait for it.
          window.clearTimeout(opening.current);
          if (e.detail === 1) opening.current = window.setTimeout(onOpenSettings, 250);
        }}
        onDoubleClick={() => {
          window.clearTimeout(opening.current);
          spot.reset();
        }}
        onContextMenu={(e) =>
          openMenu(e, [
            { label: 'Hide', onSelect: () => void setSetting(COMPANION_ENABLED_KEY, false) },
            { label: 'Change pet…', onSelect: onOpenSettings },
            ...(spot.style ? [{ label: 'Put back in its corner', onSelect: spot.reset }] : []),
            'separator',
            { label: 'Settings', onSelect: onOpenSettings },
          ])
        }
        className="block cursor-default touch-none rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        style={{ filter: 'drop-shadow(0 4px 6px rgb(0 0 0 / 0.18))' }}
      >
        <PetSprite slug={slug} name={name} anim={anim} size={size} />
      </button>
    </div>
  );
}

/** Where the pet was dropped in the window: the nearest corner and its distance from it, so a resize keeps it there. */
type Spot = { x: 'left' | 'right'; y: 'top' | 'bottom'; dx: number; dy: number };

const SPOT_KEY = 'ava.companion.spot';

function savedSpot(): Spot | null {
  try {
    const spot: unknown = JSON.parse(localStorage.getItem(SPOT_KEY) ?? 'null');
    if (!spot || typeof spot !== 'object' || !('x' in spot && 'y' in spot && 'dx' in spot && 'dy' in spot)) return null;
    const { x, y, dx, dy } = spot;
    if ((x !== 'left' && x !== 'right') || (y !== 'top' && y !== 'bottom')) return null;
    if (typeof dx !== 'number' || typeof dy !== 'number') return null;
    return { x, y, dx, dy };
  } catch {
    return null;
  }
}

/**
 * Dragging the pet around AVA's window: it follows the pointer past a few pixels, stays where it is dropped (kept on
 * this Mac, by its nearest corner) and inside the window when it shrinks. `reset` puts it back bottom right.
 */
function usePetSpot() {
  const [pet, ref] = useState<HTMLDivElement | null>(null);
  const [spot, setSpot] = useState<Spot | null>(savedSpot);
  // While dragging: the pointer's start and the pet's top left then, and where it is now.
  const press = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const [drag, setDrag] = useState<{ left: number; top: number } | null>(null);
  const justDropped = useRef(false);
  // The pet's size and the window's, measured, to keep it inside when either changes.
  const [room, setRoom] = useState({
    width: 0,
    height: 0,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
  });
  useEffect(() => {
    if (!pet) return undefined;
    const measure = () =>
      setRoom({
        width: pet.offsetWidth,
        height: pet.offsetHeight,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pet);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [pet]);

  const { width, height } = room;
  const clamp = (value: number, room: number) => Math.max(0, Math.min(value, room));
  let style: CSSProperties | undefined;
  if (drag) style = { left: drag.left, top: drag.top };
  else if (spot) {
    style = {
      [spot.x]: clamp(spot.dx, room.innerWidth - width),
      [spot.y]: clamp(spot.dy, room.innerHeight - height),
    };
  }

  function save(next: Spot | null) {
    setSpot(next);
    if (next) localStorage.setItem(SPOT_KEY, JSON.stringify(next));
    else localStorage.removeItem(SPOT_KEY);
  }

  const handlers = {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      const rect = pet?.getBoundingClientRect();
      if (e.button !== 0 || !rect) return;
      press.current = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top, moved: false };
      // Held from the start, so a quick flick that leaves the pet at once still drags it.
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
      const p = press.current;
      if (!p || e.buttons !== 1) return;
      if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= 3) return;
      p.moved = true;
      setDrag({
        left: clamp(p.left + e.clientX - p.x, window.innerWidth - width),
        top: clamp(p.top + e.clientY - p.y, window.innerHeight - height),
      });
    },
    onPointerUp: () => {
      const p = press.current;
      press.current = null;
      if (!p?.moved || !drag) return;
      justDropped.current = true;
      setDrag(null);
      const right = window.innerWidth - drag.left - width;
      const bottom = window.innerHeight - drag.top - height;
      save({
        x: drag.left <= right ? 'left' : 'right',
        y: drag.top <= bottom ? 'top' : 'bottom',
        dx: Math.round(Math.min(drag.left, right)),
        dy: Math.round(Math.min(drag.top, bottom)),
      });
    },
    onPointerCancel: () => {
      press.current = null;
      setDrag(null);
    },
  };

  return {
    ref,
    style,
    handlers,
    dragging: drag !== null,
    reset: () => save(null),
    /** The click that ends a drag: it opens nothing. */
    dropped: () => {
      const was = justDropped.current;
      justDropped.current = false;
      return was;
    },
  };
}

/**
 * Shows the pet on the desktop while `view` is set and keeps its window up to date; opens the settings or hides it
 * when the pet asks. Nothing in a browser.
 */
function useDesktopPet(view: CompanionView | null, onOpenSettings: () => void) {
  const latest = useRef(view);
  latest.current = view;
  const open = useRef(onOpenSettings);
  open.current = onOpenSettings;
  const shown = view !== null;
  const size = view?.size ?? 0;

  useEffect(() => {
    if (!native) return;
    void api.companionWindow(shown, size).catch(logFailure('Couldn’t show the companion’s window'));
  }, [shown, size]);

  const key = view ? JSON.stringify(view) : null;
  useEffect(() => {
    if (native && latest.current) void emitTo(COMPANION_WINDOW, COMPANION_VIEW, latest.current);
  }, [key]);

  useEffect(() => {
    if (!native) return undefined;
    const stops = [
      listen(COMPANION_READY, () => {
        if (latest.current) void emitTo(COMPANION_WINDOW, COMPANION_VIEW, latest.current);
      }),
      listen<CompanionAction>(COMPANION_ACTION, (e) => {
        if (e.payload === 'hide') {
          void setSetting(COMPANION_ENABLED_KEY, false);
          return;
        }
        const main = getCurrentWindow();
        void main
          .unminimize()
          .then(() => main.show())
          .then(() => main.setFocus())
          .catch(() => {});
        open.current();
      }),
    ];
    return () => {
      for (const stop of stops) void stop.then((f) => f());
    };
  }, []);
}
