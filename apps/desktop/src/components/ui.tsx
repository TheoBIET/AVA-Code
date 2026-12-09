import type { ButtonHTMLAttributes, InputHTMLAttributes, SelectHTMLAttributes } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'destructive';

/** Colour only, as DESIGN.md asks: no shadow at rest; pressed is one step darker. */
const variants: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent hover:bg-accent-hover active:bg-accent-hover/90',
  secondary:
    'border border-border-strong bg-panel text-foreground hover:border-faint/50 hover:bg-hover active:bg-active',
  ghost: 'text-muted hover:bg-hover hover:text-foreground active:bg-active',
  danger: 'text-danger hover:bg-danger/10 active:bg-danger/15',
  /** The confirming button of a destructive action. */
  destructive: 'bg-danger text-white hover:bg-danger/90 active:bg-danger/80',
};

/**
 * Icons in buttons are 16px and never shrink, whatever size class they carry. The keyboard focus shows as an accent
 * outline, off the button so it never hides its edge.
 */
const base =
  'inline-flex shrink-0 cursor-default items-center rounded-md text-[13px] font-medium select-none transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0';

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

/** Fields: a stronger edge on hover, the accent on focus, the danger colour when `aria-invalid`. */
const field =
  'min-w-0 rounded-md border text-[13px] text-foreground transition-colors duration-100 placeholder:text-muted focus:outline-none focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger';

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={`${field} h-8 border-border-strong bg-panel px-2.5 hover:border-faint/60 focus:border-accent focus:ring-1 focus:ring-accent ${className}`}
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
