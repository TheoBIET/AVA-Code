import { type ReactNode, useEffect, useRef, useState } from 'react';

/**
 * A status bar item: a small button that opens a panel above it. The panel's content mounts only while it is open,
 * so what it polls stops when it closes.
 */
export function Segment({
  label,
  button,
  children,
  align = 'left',
  width = 320,
  below = false,
  title,
  buttonClass = 'h-6',
  plain = false,
  className = '',
  openSignal,
}: {
  /** The panel's accessible name and the button's tooltip. */
  label: string;
  button: ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  width?: number;
  /** Drop the panel down from the button (the title bar) instead of up (the status bar). */
  below?: boolean;
  /** The button's tooltip, when it says more than the label. */
  title?: string;
  buttonClass?: string;
  /** `buttonClass` is the button's whole look (the sidebar's quota row), not its height alone. */
  plain?: boolean;
  /** Classes for the item's own box. */
  className?: string;
  /** Opens the panel each time it changes (a toast's action). */
  openSignal?: number;
}) {
  const [open, setOpen] = useState(false);
  const [signal, setSignal] = useState(openSignal);
  if (openSignal !== signal) {
    setSignal(openSignal);
    setOpen(true);
  }
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (e.target instanceof Node && !ref.current?.contains(e.target)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const origin = {
    'below-right': 'right-0 origin-top-right',
    'below-left': 'left-0 origin-top-left',
    'above-right': 'right-0 origin-bottom-right',
    'above-left': 'left-0 origin-bottom-left',
  }[`${below ? 'below' : 'above'}-${align}` as const];

  return (
    <div ref={ref} className={`relative ${className}`}>
      <button
        type="button"
        title={open ? undefined : (title ?? label)}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        className={
          plain
            ? buttonClass
            : `flex ${buttonClass} items-center gap-1.5 rounded-chip px-1.5 transition-colors duration-100 hover:bg-hover hover:text-foreground aria-expanded:bg-hover aria-expanded:text-foreground`
        }
      >
        {button}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={label}
          style={{ width }}
          className={`glass absolute z-30 flex glass-strong ${below ? 'top-full mt-1.5' : 'bottom-full mb-1.5'} max-h-[min(640px,80vh)] animate-lift flex-col overflow-hidden rounded-plate text-[13px] text-foreground ${origin}`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** The panel's title row. */
export function PanelHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="flex min-h-10 shrink-0 items-center gap-2 border-b border-border px-3">
      <h2 className="flex-1 font-medium">{title}</h2>
      {children}
    </header>
  );
}

/** Calls `effect` now and every `ms`, while mounted. */
export function useInterval(effect: () => void, ms: number) {
  const latest = useRef(effect);
  latest.current = effect;
  useEffect(() => {
    latest.current();
    const id = setInterval(() => latest.current(), ms);
    return () => clearInterval(id);
  }, [ms]);
}
