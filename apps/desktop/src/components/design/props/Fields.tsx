import { useEffect, useRef, useState } from 'react';

import { parseNumber } from '@/lib/design/props';

import { Input } from '../../ui';

/** A titled group of fields of the properties panel. `action` is a button at the title's end. */
export function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1.5 border-b border-border px-3 py-2.5 last:border-b-0">
      <div className="flex h-5 items-center justify-between">
        <h3 className="text-xs font-medium text-muted">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A label and its field on one line. */
export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-16 shrink-0 text-xs text-muted">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1">{children}</div>
    </div>
  );
}

/** A value of a field over several nodes: a number, none (empty) or that they differ. */
export type FieldValue = number | undefined | 'mixed';

/**
 * A number field. Typing commits on Enter or blur, an empty field clears (`onCommit(null)`), Escape reverts. Dragging
 * the label scrubs: the number moves live in the field and one commit follows on release (Shift: ten times faster).
 */
export function NumberField({
  label,
  value,
  onCommit,
  min,
  max,
  integer = false,
  step = 1,
  disabled = false,
  placeholder,
  className = '',
}: {
  label: string;
  value: FieldValue;
  onCommit: (value: number | null) => void;
  min?: number;
  max?: number;
  integer?: boolean;
  step?: number;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const scrub = useRef<{ x: number; start: number; moved: boolean; now: number } | null>(null);
  const shown = value === 'mixed' || value === undefined ? '' : String(value);
  const opts = { min, max, integer };

  const commit = (text: string) => {
    setDraft(null);
    if (text.trim() === '') {
      if (value !== undefined && value !== 'mixed') onCommit(null);
      return;
    }
    const n = parseNumber(text, opts);
    if (n !== null && n !== value) onCommit(n);
  };

  const onDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const start = typeof value === 'number' ? value : 0;
    scrub.current = { x: e.clientX, start, moved: false, now: start };
  };
  const onMove = (e: React.PointerEvent<HTMLSpanElement>) => {
    const s = scrub.current;
    if (!s) return;
    const dx = e.clientX - s.x;
    if (!s.moved && Math.abs(dx) < 3) return;
    s.moved = true;
    const n = parseNumber(String(s.start + dx * step * (e.shiftKey ? 10 : 1)), opts);
    if (n !== null) {
      s.now = n;
      setDraft(String(n));
    }
  };
  const onUp = () => {
    const s = scrub.current;
    scrub.current = null;
    if (!s?.moved) return;
    setDraft(null);
    if (s.now !== value) onCommit(s.now);
  };

  return (
    <label className={`flex min-w-0 items-center ${className}`}>
      <span
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        className={`w-5 shrink-0 text-center text-xs text-faint select-none ${disabled ? '' : 'cursor-ew-resize hover:text-foreground'}`}
      >
        {label}
      </span>
      <Input
        inputMode="decimal"
        disabled={disabled}
        value={draft ?? shown}
        placeholder={value === 'mixed' ? 'Mixed' : placeholder}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => draft !== null && commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'Escape') {
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
        className="h-7 w-full px-1.5 tabular-nums"
      />
    </label>
  );
}

/** A text field that commits on Enter or blur. */
export function TextField({
  value,
  onCommit,
  disabled = false,
  placeholder,
  label,
  mono = false,
  autoFocus = false,
  onDone,
}: {
  value: string;
  onCommit: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  label: string;
  mono?: boolean;
  autoFocus?: boolean;
  /** Called when the field loses focus, after any commit. */
  onDone?: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      aria-label={label}
      autoFocus={autoFocus}
      disabled={disabled}
      value={draft ?? value}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => {
        if (draft !== null && e.target.value !== value) onCommit(e.target.value);
        setDraft(null);
        onDone?.();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') {
          setDraft(null);
          e.currentTarget.blur();
        }
      }}
      className={`h-7 w-full px-1.5 ${mono ? 'font-mono text-xs' : ''}`}
    />
  );
}

/** A segmented choice: a few buttons, one pressed. `value` null (or mixed) presses none. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: T | null;
  options: { id: T; label: React.ReactNode; title: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="flex h-7 items-center gap-px rounded-control bg-hover p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          title={o.title}
          aria-label={o.title}
          aria-pressed={o.id === value}
          disabled={disabled}
          onClick={() => onChange(o.id)}
          className={`flex h-6 min-w-6 flex-1 items-center justify-center rounded-[5px] px-1 text-xs select-none disabled:opacity-40 [&_svg]:size-3.5 ${
            o.id === value ? 'bg-selected text-foreground' : 'text-muted hover:text-foreground'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Calls `onOutside` on a pointer press outside `ref` while `active`. */
export function useOutside(ref: React.RefObject<HTMLElement | null>, active: boolean, onOutside: () => void) {
  const latest = useRef(onOutside);
  latest.current = onOutside;
  useEffect(() => {
    if (!active) return;
    const down = (e: PointerEvent) => {
      if (ref.current && e.target instanceof globalThis.Node && !ref.current.contains(e.target)) latest.current();
    };
    document.addEventListener('pointerdown', down);
    return () => document.removeEventListener('pointerdown', down);
  }, [ref, active]);
}
