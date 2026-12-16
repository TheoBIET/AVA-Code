import { MinusIcon, PlusIcon } from '@getnothing/icons';
import { type ComponentProps, type ReactNode, useEffect, useState } from 'react';

import { setSetting } from '@/lib/appearance';
import { keyLabel } from '@/lib/platform';

import { IconButton, Input, Select } from './ui';

/**
 * The pieces every settings page is made of: a section with its title, a plate of rows, a row with its label on the
 * left and its control on the right, radio cards. Titles and labels carry `data-setting`, so the settings search can
 * scroll to them. Rows take their height from the density token (`min-h-row-setting`).
 */

/** Writes a setting to settings.json; null takes it out, back to its default. */
export const save = (key: string, value: unknown) => void setSetting(key, value);

export function Section({
  title,
  detail,
  action,
  wide = false,
  children,
}: {
  title: string;
  detail?: ReactNode;
  /** A button on the right of the title. */
  action?: ReactNode;
  /** On a page in two columns: spans both (galleries, tables, cards in a row). */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <section data-span={wide ? '' : undefined} className="flex flex-col gap-3">
      <div className="flex items-end gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5" data-setting={title}>
          <h3 className="text-[14px] font-semibold">{title}</h3>
          {detail && <p className="max-w-[65ch] text-[13px] text-muted">{detail}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Rows on one plate, with hairlines between them. */
export function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-plate bg-panel px-3.5 shadow-[inset_0_0_0_1px_var(--color-border)]">{children}</div>;
}

/** A setting's row: what it is on the left, its control on the right. */
export function Row({ label, detail, children }: { label: string; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div
      data-setting={label}
      className="flex min-h-row-setting items-center gap-6 border-b border-border py-2.5 last:border-b-0"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{label}</span>
        {detail && <span className="max-w-[62ch] text-xs leading-[17px] text-muted">{detail}</span>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  );
}

export function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={on}
      onClick={() => onChange(!on)}
      className={`relative h-[18px] w-[30px] shrink-0 rounded-full transition-colors duration-[160ms] ${on ? 'bg-accent' : 'bg-border-strong'}`}
    >
      <span
        className={`absolute top-0.5 left-0.5 size-3.5 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.25)] transition-transform duration-[160ms] ease-spring ${
          on ? 'translate-x-3' : ''
        }`}
      />
    </button>
  );
}

/** A row with a switch: the commonest setting. */
export function ToggleRow({
  label,
  detail,
  on,
  onChange,
}: {
  label: string;
  detail?: ReactNode;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Row label={label} detail={detail}>
      <Toggle label={label} on={on} onChange={onChange} />
    </Row>
  );
}

export function Stepper({
  label,
  value,
  min,
  max,
  step,
  onChange,
  unit = 'px',
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  unit?: string;
}) {
  // One control: − value +, in a hairline.
  return (
    <span className="inline-flex items-center rounded-control shadow-[inset_0_0_0_1px_var(--color-border-strong)]">
      <IconButton
        label={`Smaller ${label}`}
        disabled={value <= min}
        className="[&_svg]:size-3.5!"
        onClick={() => onChange(Math.max(min, value - step))}
      >
        <MinusIcon />
      </IconButton>
      <span className="min-w-10 px-1 text-center tabular-nums">
        {value}
        {unit ? <span className="text-faint"> {unit}</span> : null}
      </span>
      <IconButton
        label={`Larger ${label}`}
        disabled={value >= max}
        className="[&_svg]:size-3.5!"
        onClick={() => onChange(Math.min(max, value + step))}
      >
        <PlusIcon />
      </IconButton>
    </span>
  );
}

/** A select that reads as a field: opaque, a hairline. */
export function FieldSelect(props: ComponentProps<typeof Select>) {
  return <Select {...props} className="h-7 max-w-60 border-border-strong! bg-panel px-2 hover:bg-panel" />;
}

/** A one-line text setting, saved when the field is left or on Enter; empty takes the setting out. */
export function TextSetting({
  settingKey,
  value,
  label,
  placeholder,
  className = 'w-56',
  mono = true,
}: {
  settingKey: string;
  value: unknown;
  label: string;
  placeholder?: string;
  className?: string;
  mono?: boolean;
}) {
  const current = typeof value === 'string' ? value : '';
  const [text, setText] = useState(current);
  useEffect(() => setText(current), [current]);
  return (
    <Input
      aria-label={label}
      value={text}
      placeholder={placeholder}
      spellCheck={false}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text.trim() !== current && save(settingKey, text.trim() || null)}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      className={`${className} ${mono ? 'font-mono text-xs' : ''}`}
    />
  );
}

/** A whole-number setting, saved when the field is left; out of range takes the setting out. */
export function NumberSetting({
  settingKey,
  value,
  label,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
  unit,
}: {
  settingKey: string;
  value: number;
  label: string;
  min?: number;
  max?: number;
  unit?: string;
}) {
  return (
    <>
      <Input
        key={value}
        type="number"
        aria-label={label}
        defaultValue={value}
        min={min}
        max={max}
        onBlur={(e) => {
          const next = Number(e.target.value);
          if (next === value) return;
          save(settingKey, Number.isFinite(next) && next >= min && next <= max ? next : null);
        }}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className="w-24 text-right tabular-nums"
      />
      {unit && <span className="text-muted">{unit}</span>}
    </>
  );
}

export type Choice<T extends string> = {
  id: T;
  label: string;
  detail: string;
  /** A logo or an icon, on a tint. */
  icon?: ReactNode;
  /** The tint behind the icon, as classes; the hover colour by default. */
  tint?: string;
  /** A small picture of what the choice looks like, above its name. */
  preview?: ReactNode;
  /** A word after the name: "Recommended", "Default". */
  badge?: string;
  /** Under the line: tags, a status. */
  extra?: ReactNode;
};

/** Choices as radio cards: a logo or a preview, a name and one line each. */
export function Choices<T extends string>({
  label,
  value,
  options,
  onChange,
  columns = 2,
}: {
  label: string;
  value: T;
  options: readonly Choice<T>[];
  onChange: (value: T) => void;
  columns?: 1 | 2 | 3 | 4;
}) {
  // The grid follows the room it is given (a column or the whole page), not the window.
  const grid = {
    1: '',
    2: '@xl:grid-cols-2',
    3: '@xl:grid-cols-3',
    4: '@md:grid-cols-2 @3xl:grid-cols-4',
  }[columns];
  return (
    <div className="@container">
      <div role="radiogroup" aria-label={label} className={`grid gap-2.5 ${grid}`}>
        {options.map((option) => {
          const checked = value === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={checked}
              onClick={() => onChange(option.id)}
              className="group flex flex-col overflow-hidden rounded-plate border border-border bg-panel text-left transition-colors duration-[120ms] hover:border-border-strong aria-checked:border-accent aria-checked:ring-1 aria-checked:ring-accent"
            >
              {option.preview && (
                <span aria-hidden="true" className="block border-b border-border bg-plate-2 p-3">
                  {option.preview}
                </span>
              )}
              <span className="flex items-start gap-3 px-3.5 py-3">
                {option.icon && (
                  <span className={`grid size-9 shrink-0 place-items-center squircle ${option.tint ?? 'bg-hover'}`}>
                    {option.icon}
                  </span>
                )}
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-center gap-2 font-medium">
                    {option.label}
                    {option.badge && <span className="text-xs font-normal text-faint">{option.badge}</span>}
                  </span>
                  <span className="text-[13px] leading-snug text-muted">{option.detail}</span>
                  {option.extra}
                </span>
                <span
                  className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border ${checked ? 'border-accent' : 'border-border-strong'}`}
                >
                  {checked && <span className="size-2 rounded-full bg-accent" />}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Keys as the Mac draws them, each in its own cap. */
export function Keys({ keys }: { keys: string }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-chip border border-border bg-plate-2 px-1.5 font-sans text-[11px] text-muted tabular-nums">
      {keyLabel(keys)}
    </kbd>
  );
}
