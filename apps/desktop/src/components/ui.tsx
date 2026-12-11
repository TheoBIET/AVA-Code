import type { ButtonHTMLAttributes, InputHTMLAttributes, SelectHTMLAttributes } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'destructive';

/**
 * DESIGN.md › Controls: primary is the accent with a faint top light (once per view at most), secondary a raised
 * chip with a hairline, ghost a tint on hover. Every one scales to .97 when pressed.
 */
const variants: Record<Variant, string> = {
  primary:
    'bg-accent text-on-accent shadow-[inset_0_1px_0_rgb(255_255_255/0.18),0_1px_2px_color-mix(in_oklab,var(--color-accent)_40%,transparent)] hover:bg-accent-hover',
  secondary:
    'bg-raised text-foreground shadow-[inset_0_0_0_1px_var(--color-border-strong),0_1px_2px_var(--ava-sel-drop)] hover:bg-raised-hover',
  ghost: 'text-muted hover:bg-hover hover:text-foreground active:bg-active',
  danger: 'text-danger hover:bg-danger/10 active:bg-danger/15',
  /** The confirming button of a destructive action. */
  destructive: 'bg-danger text-on-danger hover:bg-danger/90',
};

/**
 * Icons in buttons are 16px and never shrink, whatever size class they carry. The keyboard focus shows as an accent
 * outline, off the button so it never hides its edge.
 */
const base =
  'press inline-flex shrink-0 cursor-default items-center rounded-control text-[13px] font-medium select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0';

export function Button({
  variant = 'secondary',
  className = '',
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type={type} className={`${base} h-7 gap-1.5 px-2.5 ${variants[variant]} ${className}`} {...props} />;
}

/** A square button holding one icon; `label` is its tooltip and accessible name. */
export function IconButton({
  label,
  variant = 'ghost',
  size = 'md',
  className = '',
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; variant?: Variant; size?: 'sm' | 'md' }) {
  return (
    <button
      type={type}
      title={label}
      aria-label={label}
      className={`${base} justify-center ${size === 'sm' ? 'size-6' : 'size-7'} ${variants[variant]} ${className}`}
      {...props}
    />
  );
}

/** Fields: opaque, a hairline that firms on hover, the accent and a soft ring on focus, danger when `aria-invalid`. */
const field =
  'min-w-0 rounded-control border text-[13px] text-foreground transition-[color,background-color,border-color,box-shadow] duration-[120ms] placeholder:text-faint focus:outline-none focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger';

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={`${field} h-8 border-border-strong bg-panel px-2.5 hover:border-faint/60 focus:border-accent focus:ring-3 focus:ring-accent/20 ${className}`}
      {...props}
    />
  );
}

/** A quiet native select, for property fields: no border until hovered or focused. */
export function Select({ className = '', ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={`${field} h-7 border-transparent bg-transparent px-1.5 hover:bg-hover focus:border-accent ${className}`}
      {...props}
    />
  );
}
