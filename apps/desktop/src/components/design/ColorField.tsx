import { useRef, useState } from 'react';

import { colorTokens, tokenOf } from '@/lib/design/props';
import { resolveValue, type TokenSet } from '@/lib/design/tokens';
import type { Mode } from '@/lib/design/types';

import { Input } from '../ui';
import { useOutside } from './props/Fields';

/** A hex colour for the native picker: the resolved value when it is one, else black. */
function pickerValue(resolved: string | null): string {
  const m = resolved && /^#([0-9a-f]{3}|[0-9a-f]{6})/i.exec(resolved);
  if (!m) return '#000000';
  const hex = m[1] ?? '000';
  return hex.length === 3 ? `#${[...hex].map((c) => c + c).join('')}` : `#${hex}`;
}

/**
 * A colour of a design: a token from the list (stored `var(--name)`) or a literal typed in or picked (hex, rgb(),
 * oklch()). A token the design cannot resolve shows "missing token". `value` undefined is empty, `mixed` differs
 * between the selected nodes.
 */
export function ColorField({
  label,
  value,
  mixed = false,
  tokens,
  mode,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string | undefined;
  mixed?: boolean;
  tokens: TokenSet;
  mode: Mode;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useOutside(box, open, () => setOpen(false));

  const resolved = value === undefined || mixed ? null : resolveValue(value, tokens, mode);
  const token = value === undefined || mixed ? null : tokenOf(value);
  const unresolved = value !== undefined && !mixed && resolved === null;
  const list = colorTokens(tokens, mode);

  return (
    <div ref={box} className="relative flex min-w-0 flex-1 items-center gap-1">
      <button
        type="button"
        disabled={disabled}
        title="Pick a token"
        aria-label={`${label}: pick a token`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="size-7 shrink-0 rounded-control border border-border-strong disabled:opacity-50"
        style={{ background: resolved ?? 'transparent' }}
      />
      <Input
        aria-label={label}
        aria-invalid={unresolved || undefined}
        disabled={disabled}
        value={draft ?? (mixed ? '' : (token ?? value ?? ''))}
        placeholder={mixed ? 'Mixed' : 'None'}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => {
          if (draft !== null && e.target.value.trim() && e.target.value.trim() !== value)
            onChange(e.target.value.trim());
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'Escape') {
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
        className={`h-7 min-w-0 flex-1 px-1.5 font-mono text-xs ${unresolved ? 'text-danger' : ''}`}
      />
      {unresolved && <span className="shrink-0 text-xs text-danger">missing token</span>}
      <input
        type="color"
        aria-label={`${label}: pick a colour`}
        disabled={disabled}
        value={pickerValue(resolved)}
        onChange={(e) => onChange(e.target.value)}
        className="size-7 shrink-0 cursor-pointer rounded-control border-0 bg-transparent p-0.5 disabled:opacity-50"
      />
      {open && (
        <div
          role="listbox"
          aria-label="Colour tokens"
          className="absolute top-8 left-0 z-20 flex max-h-56 w-56 flex-col overflow-y-auto rounded-control bg-raised p-1 shadow-[inset_0_0_0_1px_var(--color-border-strong),0_6px_20px_var(--ava-sel-drop)]"
        >
          {list.length === 0 && <p className="px-2 py-1.5 text-xs text-muted">No colour tokens yet.</p>}
          {list.map((t) => (
            <button
              key={t.name}
              type="button"
              role="option"
              aria-selected={token === t.name}
              onClick={() => {
                onChange(`var(--${t.name})`);
                setOpen(false);
              }}
              className={`flex h-7 shrink-0 items-center gap-2 rounded-[5px] px-2 text-left text-[13px] hover:bg-hover ${token === t.name ? 'bg-selected' : ''}`}
            >
              <span
                className="size-4 shrink-0 rounded-[4px] border border-border-strong"
                style={{ background: t.value }}
              />
              <span className="min-w-0 flex-1 truncate">{t.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
