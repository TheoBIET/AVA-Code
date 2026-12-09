import type { ButtonHTMLAttributes, InputHTMLAttributes, SelectHTMLAttributes } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'destructive';

const variants: Record<Variant, string> = {
  primary: 'bg-accent font-medium text-on-accent hover:bg-accent-hover',
  secondary: 'border border-border-strong bg-panel text-foreground hover:bg-hover',
  ghost: 'text-muted hover:bg-hover hover:text-foreground',
  danger: 'text-danger hover:bg-danger/10',
  /** The confirming button of a destructive action. */
  destructive: 'bg-danger font-medium text-white hover:bg-danger/90',
};

/** Icons in buttons are 16px and never shrink, whatever size class they carry. */
const base =
  'inline-flex shrink-0 items-center rounded-md text-[13px] transition-colors duration-100 disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0';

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

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={`h-8 min-w-0 rounded-md border border-border-strong bg-panel px-2.5 text-[13px] text-foreground focus:border-accent focus:outline-none focus-visible:outline-none ${className}`}
      {...props}
    />
  );
}

/** A quiet native select, for property fields: no border until hovered or focused. */
export function Select({ className = '', ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={`h-7 min-w-0 rounded-md border border-transparent bg-transparent px-1.5 text-[13px] text-foreground hover:bg-hover focus:border-accent focus:outline-none focus-visible:outline-none ${className}`}
      {...props}
    />
  );
}
