import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { errorMessage } from '@/lib/api';
import { CloudflareIcon } from '@/lib/brandIcons';
import { keep, peek } from '@/lib/cache';

/**
 * What `load` gives for `key`, kept in the session cache so the tab opens on the last answer; read again when the key
 * changes or on `reload`. `set` changes it in place, for optimistic edits.
 */
export function useLoaded<T>(key: string | null, load: () => Promise<T>) {
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  });
  const [state, setState] = useState<{ key: string | null; value: T | null; error: string | null }>(() => ({
    key,
    value: key ? peek<T>(key) : null,
    error: null,
  }));
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    loader.current().then(
      (value) => live && setState({ key, value: keep(key, value), error: null }),
      (e: unknown) =>
        live && setState((s) => ({ key, value: s.key === key ? s.value : peek<T>(key), error: errorMessage(e) })),
    );
    return () => {
      live = false;
    };
  }, [key, version]);
  const current = state.key === key;
  const set = useCallback(
    (update: (value: T) => T) =>
      setState((s) => {
        if (s.value === null || !key) return s;
        return { ...s, value: keep(key, update(s.value)) };
      }),
    [key],
  );
  const cached = key ? peek<T>(key) : null;
  return {
    value: current ? state.value : cached,
    error: current ? state.error : null,
    reload: useCallback(() => setVersion((v) => v + 1), []),
    set,
  };
}

/** A view's empty or failed state: the brand's mark, a title, a line and what to do. */
export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="grid h-full place-items-center overflow-y-auto p-8">
      <div className="flex w-full max-w-md flex-col items-center gap-2 text-center">
        <CloudflareIcon className="size-6 text-faint" />
        <p className="font-medium">{title}</p>
        {children && <div className="text-[13px] text-muted">{children}</div>}
        {action && <div className="mt-2 flex items-center gap-2">{action}</div>}
      </div>
    </div>
  );
}

/** A small glass dialog over the window; Escape or a click outside closes it. */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div
      className="fixed inset-0 z-[60] grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="glass relative flex w-full max-w-md animate-sheet flex-col gap-3 rounded-sheet p-5 glass-strong"
      >
        <h2 className="text-[15px] font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

/** A labelled field of a dialog's form. */
export function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    // oxlint-disable-next-line jsx-a11y/label-has-associated-control -- the control is the child
    <label className={`flex min-w-0 flex-col gap-1 ${className}`}>
      <span className="text-xs text-muted">{label}</span>
      {children}
    </label>
  );
}

/** A state as a dot and a word: mint when good, amber while it moves, coral when it failed, faint otherwise. */
export function StateDot({ tone, label }: { tone: 'good' | 'busy' | 'bad' | 'idle'; label: string }) {
  const dot = {
    good: 'bg-success shadow-[0_0_0_3px] shadow-success/20',
    busy: 'bg-warning',
    bad: 'bg-danger/80',
    idle: 'bg-faint',
  }[tone];
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-[13px] text-muted">
      <span className={`size-2 rounded-full ${dot}`} />
      {label}
    </span>
  );
}
