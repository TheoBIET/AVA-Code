import {
  type CSSProperties,
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { browserRects } from '@/lib/browserCovers';
import { type Align, type Placement, type Rect, type Side, place, shiftInside } from '@/lib/placement';

const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

export const rectOf = (el: Element): Rect => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

/**
 * Places a `fixed` element beside `anchor` (`lib/placement.ts`): flipped and slid to stay in the window, and off the
 * built-in browser's views when it can. Hidden until measured, so it never shows in the wrong place first.
 */
export function useFloating<T extends HTMLElement>(
  anchor: Rect | null,
  { side = 'bottom', align = 'center', offset = 6 }: { side?: Side; align?: Align; offset?: number } = {},
): { ref: RefObject<T | null>; style: CSSProperties; placement: Placement | null } {
  const ref = useRef<T>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor) return;
    // The box's own size: its entrance animation may be scaling it.
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    setPlacement(place(anchor, size, { side, align, offset, viewport: viewport(), avoid: browserRects() }));
  }, [anchor, side, align, offset]);
  const style: CSSProperties = placement
    ? { left: placement.left, top: placement.top }
    : { left: 0, top: 0, visibility: 'hidden' };
  return { ref, style, placement };
}

/**
 * Keeps a popover laid out by CSS (under or above its button) inside the window: once it shows, it is slid back in
 * by the distance it overflows, 8 px from the edges. `translate` adds to its entrance animation's `transform`.
 */
export function useKeepInside<T extends HTMLElement>(open: boolean): RefObject<T | null> {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    el.style.translate = '';
    // Measured at rest: its entrance starts it scaled and lowered. It has not painted yet, so it starts over unseen.
    el.style.animationName = 'none';
    const box = el.getBoundingClientRect();
    el.style.animationName = '';
    const { dx, dy } = shiftInside(
      { left: box.left, top: box.top, width: el.offsetWidth, height: el.offsetHeight },
      viewport(),
    );
    if (dx !== 0 || dy !== 0) el.style.translate = `${dx}px ${dy}px`;
  }, [open]);
  return ref;
}

/** A tooltip, portalled to the page (glass is a containing block for anything fixed inside it) and kept in the window. */
export function Tooltip({
  anchor,
  children,
  side = 'bottom',
  align = 'center',
  className = 'px-2 py-1 text-xs',
}: {
  anchor: Rect;
  children: ReactNode;
  side?: Side;
  align?: Align;
  className?: string;
}) {
  const { ref, style } = useFloating<HTMLDivElement>(anchor, { side, align, offset: 8 });
  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      style={style}
      className={`glass pointer-events-none fixed z-[80] animate-fade rounded-control whitespace-nowrap text-foreground glass-strong ${className}`}
    >
      {children}
    </div>,
    document.body,
  );
}

type TipOptions = { side?: Side; align?: Align; className?: string; delay?: number };

/**
 * Tooltips for a group of controls, one at a time: spread `tipProps(label)` on each; `node` goes anywhere in the tree.
 * They show on hover (after `delay`) and on keyboard focus.
 */
export function useTooltip({ side = 'bottom', align = 'center', className, delay = 0 }: TipOptions = {}) {
  const [tip, setTip] = useState<{ label: ReactNode; anchor: Rect } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const hide = () => {
    window.clearTimeout(timer.current);
    setTip(null);
  };
  const show = (label: ReactNode, el: HTMLElement, wait: number) => {
    window.clearTimeout(timer.current);
    const open = () => setTip({ label, anchor: rectOf(el) });
    if (wait > 0) timer.current = window.setTimeout(open, wait);
    else open();
  };
  const tipProps = (label: ReactNode) => ({
    onMouseEnter: (e: MouseEvent<HTMLElement>) => show(label, e.currentTarget, delay),
    onMouseLeave: hide,
    onFocus: (e: FocusEvent<HTMLElement>) => {
      if (e.currentTarget.matches(':focus-visible')) show(label, e.currentTarget, 0);
    },
    onBlur: hide,
    onPointerDown: hide,
  });
  const node = tip && (
    <Tooltip anchor={tip.anchor} side={side} align={align} className={className}>
      {tip.label}
    </Tooltip>
  );
  return { tipProps, hide, node };
}
