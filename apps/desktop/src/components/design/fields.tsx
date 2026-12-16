import { type ReactNode, useEffect, useRef, useState } from 'react';

import { draftAfter } from '@/lib/design/layers';

import { Input } from '../ui';

/** A titled block of the panel, under a hairline. */
export function Block({ title, children, action }: { title?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t border-border px-3 py-3 first:border-t-0">
      {(title || action) && (
        <div className="flex min-h-5 items-center justify-between gap-2">
          {title && <h3 className="text-[11px] font-medium text-faint">{title}</h3>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** A label left, its field right, on one 30 px line. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-h-[30px] items-center gap-2">
      <span className="w-14 shrink-0 text-[12px] text-muted">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1">{children}</div>
    </label>
  );
}

/** Leaves a field for its panel, which takes the canvas's keys: ⌘Z right after a change takes it back. */
function leave(field: HTMLElement) {
  field.blur();
  field.closest<HTMLElement>('[data-command-scope]')?.focus({ preventScroll: true });
}

/** A text field kept on Enter or blur (Escape puts the value back); `check` says why a value is refused. */
export function CommitField({
  value,
  label,
  onCommit,
  check,
  mono = false,
  maxLength,
  placeholder,
}: {
  value: string;
  label: string;
  onCommit: (value: string) => void;
  check?: (value: string) => string | null;
  mono?: boolean;
  maxLength?: number;
  placeholder?: string;
}) {
  const [text, setText] = useState(value);
  const [error, setError] = useState<string | null>(null);
  // A new value (an agent's batch) shows unless the user is typing: their text is not replaced under them.
  const shown = useRef(value);
  useEffect(() => {
    const before = shown.current;
    shown.current = value;
    setText((t) => draftAfter(t, before, value));
    setError(null);
  }, [value]);
  const commit = () => {
    if (text === value) return;
    const why = check?.(text) ?? null;
    setError(why);
    if (!why) onCommit(text);
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <Input
        aria-label={label}
        aria-invalid={error ? true : undefined}
        value={text}
        maxLength={maxLength}
        placeholder={placeholder}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') leave(e.currentTarget);
          else if (e.key === 'Escape') {
            setText(value);
            setError(null);
            e.currentTarget.blur();
          }
          e.stopPropagation();
        }}
        className={`h-7 w-full ${mono ? 'font-mono text-[12px]' : ''}`}
      />
      {error && <p className="text-[11px] text-danger">{error}</p>}
    </div>
  );
}

/** A number field kept on Enter or blur. */
export function NumberField({
  value,
  label,
  onCommit,
}: {
  value: number;
  label: string;
  onCommit: (n: number) => void;
}) {
  return (
    <CommitField
      value={String(Math.round(value))}
      label={label}
      mono
      check={(t) => (/^\d{1,5}$/.test(t.trim()) ? null : 'A whole number')}
      onCommit={(t) => onCommit(Number(t.trim()))}
    />
  );
}

/**
 * A length in pixels of the page: the arrows move it by 1 (Shift: 10) and it shows at once (`onPreview`); it is kept a
 * moment after the last key, on Enter or on blur. Escape puts it back.
 */
export function PixelField({
  label,
  mark,
  value,
  min = 0,
  disabled,
  onPreview,
  onCommit,
}: {
  label: string;
  mark: ReactNode;
  value: number | null;
  min?: number;
  disabled?: boolean;
  onPreview: (px: number | null) => void;
  onCommit: (px: number) => void;
}) {
  const shown = value === null ? '' : String(Math.round(value * 100) / 100);
  const [text, setText] = useState(shown);
  const last = useRef(shown);
  const timer = useRef(0);
  useEffect(() => {
    const before = last.current;
    last.current = shown;
    setText((t) => draftAfter(t, before, shown));
  }, [shown]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const read = (t: string) => (/^-?\d{1,4}(\.\d{1,2})?$/.test(t.trim()) ? Math.max(min, Number(t.trim())) : null);
  const commit = (t: string) => {
    window.clearTimeout(timer.current);
    const px = read(t);
    if (px === null) {
      setText(shown);
      onPreview(null);
    } else if (String(px) !== shown) onCommit(px);
  };
  return (
    <label className="flex min-w-0 flex-1 items-center gap-1.5">
      <span className="grid w-4 shrink-0 place-items-center text-[11px] text-faint" aria-hidden>
        {mark}
      </span>
      <Input
        aria-label={label}
        title={label}
        inputMode="decimal"
        value={text}
        disabled={disabled}
        className="h-7 w-full font-mono text-[12px]"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text !== last.current && commit(text)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            commit(text);
            leave(e.currentTarget);
          } else if (e.key === 'Escape') {
            window.clearTimeout(timer.current);
            setText(shown);
            onPreview(null);
            e.currentTarget.blur();
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const by = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1);
            const next = Math.max(min, (read(text) ?? value ?? 0) + by);
            setText(String(next));
            onPreview(next);
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => commit(String(next)), 600);
          }
        }}
      />
    </label>
  );
}
