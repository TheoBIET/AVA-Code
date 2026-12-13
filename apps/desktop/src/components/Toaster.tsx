import { CheckCircleIcon, CircleNotchIcon, InfoIcon, WarningCircleIcon, WarningIcon, XIcon } from '@getnothing/icons';
import { Toaster as Sonner } from 'sonner';

/**
 * The app's one toaster (`lib/notify.ts` fills it): bottom right, above the status bar, in the panel's colours, so it
 * follows the theme. Compact: an icon of its kind, a title, one line of detail and an optional action.
 */
export function Toaster() {
  return (
    <Sonner
      position="bottom-right"
      offset={{ bottom: 40, right: 16 }}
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
