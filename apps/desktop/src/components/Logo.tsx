/** The AVA Code mark: an "A" drawn as a prompt caret, its crossbar a text cursor. Same drawing as `brand/logo.svg`. */
export function Logo({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <path d="M12 0C2.4 0 0 2.4 0 12s2.4 12 12 12 12-2.4 12-12S21.6 0 12 0Z" fill="var(--color-foreground)" />
      <path
        d="M6.6 17.6 12 6.2l5.4 11.4"
        fill="none"
        stroke="var(--color-window)"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="9.8" y="13.4" width="4.4" height="1.9" rx="0.5" fill="var(--color-accent)" />
    </svg>
  );
}
