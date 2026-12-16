import { type ReactNode, useEffect } from 'react';

/** A dialog on the glass, as AVA's others: Escape or a click outside closes it. */
export function Dialog({
  title,
  detail,
  onClose,
  footer,
  children,
  wide = false,
}: {
  title: string;
  detail?: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
  /** Wider, for a map of several rows. */
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-[60] grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`glass relative flex max-h-[88vh] w-full ${wide ? 'max-w-2xl' : 'max-w-xl'} animate-sheet flex-col rounded-sheet glass-strong`}
      >
        <header className="flex flex-col gap-1 px-5 pt-5 pb-3">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {detail && <p className="text-[13px] text-muted">{detail}</p>}
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pb-4">{children}</div>
        {footer && <footer className="flex items-center justify-end gap-2 px-5 pt-1 pb-5">{footer}</footer>}
      </div>
    </div>
  );
}
