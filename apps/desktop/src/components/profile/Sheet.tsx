import { XIcon } from '@getnothing/icons';
import { type ReactNode, useEffect } from 'react';

import type { IconComponent } from '@/lib/icons';

import { IconButton } from '../ui';

/**
 * A sheet that rises over the page, as iOS's: a title, a close button and a scrolling body. Escape and a click on the
 * dimmed page close it.
 */
export function Sheet({
  title,
  subtitle,
  icon: Icon,
  wide = false,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  icon?: IconComponent;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[55] grid animate-fade place-items-end bg-black/45 p-4 sm:place-items-center"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`flex max-h-[min(760px,88vh)] w-full animate-sheet flex-col overflow-hidden rounded-2xl border border-border-strong bg-panel shadow-[0_24px_64px_rgb(0_0_0/0.35)] ${
          wide ? 'max-w-[980px]' : 'max-w-[420px]'
        }`}
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
          {Icon && (
            <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border text-muted">
              <Icon className="size-4" />
            </span>
          )}
          <div className="flex min-w-0 flex-col">
            <h2 className="truncate text-[15px] font-semibold tracking-[-0.01em]">{title}</h2>
            {subtitle && <p className="truncate text-xs text-muted">{subtitle}</p>}
          </div>
          <IconButton label="Close" className="ml-auto" onClick={onClose}>
            <XIcon className="size-4" />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </section>
    </div>
  );
}
