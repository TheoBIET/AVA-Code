import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';

declare module 'react' {
  /** CSS variables in `style`, as the motion classes read them (`--reveal-delay`, `--draw-i`…). */
  interface CSSProperties {
    [variable: `--${string}`]: string | number | undefined;
  }
}

/**
 * DESIGN.md › Motion, for views that arrive: blocks settle in as they scroll into view, numbers roll to their value,
 * charts draw in. Each plays once, when first seen, and never again at rest. Reduced motion shows everything at once.
 */

const REDUCE = '(prefers-reduced-motion: reduce)';

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia(REDUCE).matches);
  useEffect(() => {
    const query = window.matchMedia(REDUCE);
    const change = () => setReduced(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return reduced;
}

/** True once the element has shown itself in the viewport, and from then on. */
export function useSeen<T extends Element>(): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || seen) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      // Any part of it, 40 px above the bottom edge: a tall README counts as seen once its top shows.
      { threshold: 0, rootMargin: '0px 0px -40px 0px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen]);
  return [ref, seen];
}

/**
 * A block that settles in (a short rise out of a soft blur) when it first scrolls into view; `order` staggers the ones
 * that arrive together, 60 ms apart. Its charts (`draw-x`, `draw-y`) draw in at the same moment.
 */
export function Reveal({
  children,
  order = 0,
  className = '',
}: {
  children: ReactNode;
  order?: number;
  className?: string;
}) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  return (
    <div
      ref={ref}
      data-seen={seen || undefined}
      style={{ '--reveal-delay': `${order * 60}ms` }}
      className={`reveal ${className}`}
    >
      {children}
    </div>
  );
}

/**
 * A number that rolls to its value like an odometer when first seen, and to each new value after: every digit is a
 * column of 0 to 9 that slides, the left ones a beat behind. Text around the digits (`11 h 38`, `3 of 11`) stays put.
 */
export function Roll({ value, className = '' }: { value: string | number; className?: string }) {
  const text = String(value);
  const [ref, seen] = useSeen<HTMLSpanElement>();
  const chars = [...text];
  return (
    <span ref={ref} className={`num inline-flex whitespace-pre ${className}`}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="inline-flex">
        {chars.map((char, i) => {
          // Keyed from the right, so 9 → 10 adds a digit at the left and the units roll in place.
          const key = chars.length - i;
          const digit = /\d/.test(char) ? Number(char) : null;
          if (digit === null) return <span key={`c${key}`}>{char}</span>;
          return (
            <span key={`d${key}`} className="roll-digit" style={{ '--roll-i': key }}>
              <span className="roll-strip" style={{ '--roll-to': seen ? digit : 0 }}>
                {'0123456789'.split('').map((d) => (
                  <span key={d}>{d}</span>
                ))}
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}
