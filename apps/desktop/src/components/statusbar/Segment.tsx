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
}: {
  /** The panel's accessible name and the button's tooltip. */
  label: string;
  button: ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  width?: number;
}) {
  const [open, setOpen] = useState(false);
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

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        title={open ? undefined : label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        className="flex h-6 items-center gap-1.5 rounded px-1.5 text-muted transition-colors duration-100 hover:bg-hover hover:text-foreground aria-expanded:bg-hover aria-expanded:text-foreground"
      >
        {button}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={label}
          style={{ width }}
          className={`absolute bottom-full z-30 mb-1.5 flex max-h-[min(640px,80vh)] animate-pop flex-col overflow-hidden rounded-lg border border-border-strong bg-panel text-[13px] text-foreground shadow-[0_8px_28px_rgb(0_0_0/0.22)] ${align === 'right' ? 'right-0 origin-bottom-right' : 'left-0 origin-bottom-left'}`}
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
