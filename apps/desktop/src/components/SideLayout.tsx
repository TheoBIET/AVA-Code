import { type CSSProperties, type ReactNode, type Ref, useLayoutEffect, useRef, useState } from 'react';

/**
 * A page of a main column and a side column that stays in view: the side sticks `top` px under the top of the view's
 * scroll container (never the window), and when it is taller than what is left of the view it scrolls on its own
 * instead of being cut. It lets go with the end of the main column. A side longer than the main column has nothing to
 * stick against: it scrolls with the page, whole, and the main column sticks instead. Narrower than `minWidth`, the side falls under the main column (or
 * above it, on the left) and scrolls with the page.
 *
 * The side's top is plain CSS: nothing is measured on scroll, so it never jumps while the page loads. Only sizes are
 * watched (the scroll container's, the two columns'). `bleed` keeps room around the side for hover shadows, rings and outlines
 * that its own scroll would otherwise clip; `lift` raises it above the grid (an avatar over a cover).
 */
export function SideLayout({
  side,
  children,
  sideWidth,
  minWidth,
  sidePosition = 'right',
  gap = 24,
  top = 16,
  bottom = 16,
  bleed = 8,
  lift = 0,
  sideLabel,
  sideRef,
  className = '',
  sideClassName = '',
}: {
  side: ReactNode;
  children: ReactNode;
  sideWidth: number;
  /** The layout's own width from which the side stands beside the main column. */
  minWidth: number;
  sidePosition?: 'left' | 'right';
  gap?: number;
  top?: number;
  bottom?: number;
  bleed?: number;
  lift?: number;
  sideLabel?: string;
  sideRef?: Ref<HTMLElement>;
  className?: string;
  sideClassName?: string;
}) {
  const layout = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState(false);
  const [view, setView] = useState<number | null>(null);
  const [longer, setLonger] = useState(false);

  // Before the first paint: the page never shows one column, then two.
  useLayoutEffect(() => {
    const element = layout.current;
    if (!element) return undefined;
    const scroller = scrollParent(element);
    const measure = () => {
      setSplit(element.clientWidth >= minWidth);
      setView(scroller ? scroller.clientHeight : window.innerHeight);
      if (main.current && content.current) setLonger(content.current.offsetHeight - lift > main.current.offsetHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const watched of [element, scroller, main.current, content.current]) if (watched) observer.observe(watched);
    return () => observer.disconnect();
  }, [minWidth, lift]);

  const columns = sidePosition === 'right' ? `minmax(0,1fr) ${sideWidth}px` : `${sideWidth}px minmax(0,1fr)`;
  // The shorter column sticks (the side, nearly always), keeping `bleed` of room on each side inside its own scroll;
  // the side's `lift` holds either way.
  const stick: CSSProperties = {
    position: 'sticky',
    top: top - bleed,
    alignSelf: 'start',
    margin: -bleed,
    padding: bleed,
    maxHeight: view === null ? undefined : Math.max(240, view - top - bottom + bleed * 2),
    overflowY: 'auto',
    // Its own scroll shows no bar: the page's bar beside it is enough, and a second one in the column looks broken.
    scrollbarWidth: 'none',
  };
  let sideStyle: CSSProperties | undefined;
  let mainStyle: CSSProperties | undefined;
  if (split && longer) {
    sideStyle = { marginTop: -lift };
    mainStyle = stick;
  } else if (split) sideStyle = { ...stick, marginTop: -bleed - lift };

  const aside = (
    <aside ref={sideRef} aria-label={sideLabel} style={sideStyle} className="min-w-0 [&::-webkit-scrollbar]:hidden">
      <div ref={content} className={sideClassName}>
        {side}
      </div>
    </aside>
  );
  return (
    <div
      ref={layout}
      style={{ display: split ? 'grid' : 'flex', gap, gridTemplateColumns: split ? columns : undefined }}
      className={`${split ? 'items-start' : 'flex-col'} ${className}`}
    >
      {sidePosition === 'left' && aside}
      <div style={mainStyle} className="min-w-0 [&::-webkit-scrollbar]:hidden">
        <div ref={main}>{children}</div>
      </div>
      {sidePosition === 'right' && aside}
    </div>
  );
}

/** The nearest ancestor that scrolls vertically: the view's own scroll container. */
function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return null;
}
