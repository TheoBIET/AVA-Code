import { useId } from 'react';

const SQUIRCLE = 'M12 0C2.4 0 0 2.4 0 12s2.4 12 12 12 12-2.4 12-12S21.6 0 12 0Z';
const EDGE = 'M12 .25C2.6.25.25 2.6.25 12S2.6 23.75 12 23.75 23.75 21.4 23.75 12 21.4.25 12 .25Z';

/** The AVA Code mark: an "A" drawn as a prompt caret, its crossbar a text cursor, on AVA's own graphite squircle. */
export function Logo({ className = 'size-7' }: { className?: string }) {
  const ground = `${useId()}-ground`;
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={ground} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#25262c" />
          <stop offset="1" stopColor="#16171b" />
        </linearGradient>
      </defs>
      <path d={SQUIRCLE} fill={`url(#${ground})`} />
      <path d={EDGE} fill="none" stroke="#ffffff" strokeOpacity="0.12" strokeWidth="0.5" />
      <path
        d="M6.6 17.6 12 6.2l5.4 11.4"
        fill="none"
        stroke="#f4f4f5"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="9.8" y="13.4" width="4.4" height="1.9" rx="0.5" fill="#6e73f0" />
    </svg>
  );
}
