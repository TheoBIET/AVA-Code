import { CheckCircleIcon, CircleNotchIcon, InfoIcon, WarningCircleIcon, WarningIcon, XIcon } from '@getnothing/icons';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Toaster as Sonner } from 'sonner';

import { TOAST_OFFSET, browserRects, onBrowserRects, toastCorner, watchCovers } from '@/lib/browserCovers';

/** Sonner's toast width, and the height of a stack of one toast before any shows. */
const WIDTH = 356;
const ONE_TOAST = 64;

/** The window's size, followed through resizes (`useSyncExternalStore`). */
const onResize = (listener: () => void) => {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
};
const windowSize = () => `${window.innerWidth}x${window.innerHeight}`;

/** The height the toasts take now, from the top of the highest to the bottom of the lowest, in steps of 8 px. */
function stackHeight(): number {
  const boxes = [...document.querySelectorAll('[data-sonner-toast]')].map((el) => el.getBoundingClientRect());
  if (boxes.length === 0) return ONE_TOAST;
  const height = Math.max(...boxes.map((b) => b.bottom)) - Math.min(...boxes.map((b) => b.top));
  return Math.max(ONE_TOAST, Math.ceil(height / 8) * 8);
}

/**
 * The app's one toaster (`lib/notify.ts` fills it): bottom right, above the status bar, in the panel's colours, so it
 * follows the theme. Compact: an icon of its kind, a title, one line of detail and an optional action.
 *
 * The built-in browser's views are native, drawn above the page: when one fills the bottom right corner, the toasts
 * move to the first corner it leaves free, rather than hide the page each time one comes.
 */
export function Toaster() {
  const views = useSyncExternalStore(onBrowserRects, browserRects);
  const [width, height] = useSyncExternalStore(onResize, windowSize).split('x').map(Number);
  // The stack's real height, measured as toasts come and go; only while a browser view shows, the one time it counts.
  const [stack, setStack] = useState(ONE_TOAST);
  const watching = views.length > 0;
  useEffect(() => {
    if (!watching) return undefined;
    setStack(stackHeight());
    return watchCovers(() => setStack(stackHeight()));
  }, [watching]);
  const corner = toastCorner({ width: WIDTH, height: stack }, { width: width ?? 0, height: height ?? 0 }, views);
  return (
    <Sonner
      position={corner}
      offset={TOAST_OFFSET}
      gap={8}
      visibleToasts={4}
      closeButton
      icons={{
        error: <WarningCircleIcon className="size-4 text-danger" />,
        success: <CheckCircleIcon className="size-4 text-success" />,
        info: <InfoIcon className="size-4 text-muted" />,
        warning: <WarningIcon className="size-4 text-warning" />,
        loading: <CircleNotchIcon className="size-4 animate-spin text-muted" />,
        close: <XIcon className="size-3" />,
      }}
      toastOptions={{
        unstyled: true,
        classNames: {
          // The only shadow DESIGN.md allows: the floating toast.
          toast:
            'group flex w-[var(--width)] items-start gap-2.5 rounded-lg border border-border-strong bg-panel py-2.5 pr-8 pl-3 font-sans text-[13px] text-foreground shadow-[0_4px_16px_rgb(0_0_0/0.18)]',
          icon: 'mt-px flex size-4 shrink-0 items-center justify-center',
          content: 'flex min-w-0 flex-1 flex-col gap-0.5',
          title: 'font-medium leading-5',
          description: 'line-clamp-2 text-xs leading-[18px] text-muted',
          actionButton:
            'ml-1 inline-flex h-6 shrink-0 cursor-default items-center self-center rounded-md border border-border-strong bg-panel px-2 text-xs font-medium text-foreground transition-colors duration-100 hover:bg-hover active:bg-active',
          // Top right, on hover or focus: the toast leaves room for it.
          closeButton:
            'absolute top-1.5 right-1.5 flex size-5 items-center justify-center rounded-md text-muted opacity-0 transition-opacity duration-100 group-hover:opacity-100 hover:bg-hover hover:text-foreground focus-visible:opacity-100',
        },
      }}
    />
  );
}
