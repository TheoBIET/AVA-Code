import { Button } from '@ava/ui';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

/**
 * What floats over the console: the confirmation of a destructive action (a glass dialog) and toasts (bottom right,
 * an icon of their kind, a title, the reason in one muted line).
 */

export function ConfirmDialog({
  title,
  children,
  confirm,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  /** The confirming button's word: "Delete usage". */
  confirm: string;
  onConfirm: () => Promise<void> | void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const key = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  async function go() {
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 grid animate-fade place-items-center bg-black/25 p-6 backdrop-blur-[6px] dark:bg-black/45"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        className="glass relative flex w-full max-w-[420px] animate-sheet flex-col gap-4 rounded-sheet p-5 glass-strong"
      >
        <div className="flex flex-col gap-1.5">
          <h2 id="confirm-title" className="text-[15px] font-semibold">
            {title}
          </h2>
          <div className="text-[13px] leading-[19px] text-muted">{children}</div>
        </div>
        <div className="flex justify-end gap-2">
          <Button autoFocus onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void go()}>
            {confirm}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

type Toast = { id: number; kind: 'error' | 'success'; title: string; detail?: string };

let toasts: Toast[] = [];
let next = 1;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

export function notify(kind: Toast['kind'], title: string, detail?: string) {
  const id = next++;
  toasts = [...toasts, { id, kind, title, detail }].slice(-4);
  emit();
  setTimeout(() => dismiss(id), kind === 'error' ? 7000 : 3500);
}

function dismiss(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function Toaster() {
  const list = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => toasts,
  );
  return createPortal(
    <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-[340px] flex-col gap-2">
      {list.map((toast) => (
        <div
          key={toast.id}
          role={toast.kind === 'error' ? 'alert' : 'status'}
          className="glass pointer-events-auto relative flex animate-lift items-start gap-2.5 rounded-glass px-3.5 py-3 glass-strong"
        >
          {toast.kind === 'error' ? (
            <CircleAlert className="mt-px size-4 shrink-0 text-danger" aria-hidden="true" />
          ) : (
            <CircleCheck className="mt-px size-4 shrink-0 text-success" aria-hidden="true" />
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="font-medium">{toast.title}</span>
            {toast.detail && <span className="text-xs text-muted">{toast.detail}</span>}
          </div>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => dismiss(toast.id)}
            className="-mt-0.5 -mr-1 grid size-6 press place-items-center rounded-control text-faint hover:bg-hover hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
