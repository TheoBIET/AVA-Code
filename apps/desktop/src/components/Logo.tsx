import { useId } from 'react';

import { useAppearance } from '@/lib/appearance';
import { APP_ICONS } from '@/lib/appIcon';

/**
 * The AVA Code mark: an "A" drawn as a prompt caret, its crossbar a text cursor, in the colours of the app icon picked
 * in Settings › Appearance. Same drawing as `brand/logo.svg`, but in AVA's squircle, the shape of icons inside the app.
 */
export function Logo({ className = '' }: { className?: string }) {
  const [appearance] = useAppearance();
  const icon = APP_ICONS.find((i) => i.id === appearance.appIcon) ?? APP_ICONS[0];
  const ground = `${useId()}-ground`;
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={ground} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={icon.ground[0]} />
          <stop offset="1" stopColor={icon.ground[1]} />
        </linearGradient>
      </defs>
      <path d="M12 0C2.4 0 0 2.4 0 12s2.4 12 12 12 12-2.4 12-12S21.6 0 12 0Z" fill={`url(#${ground})`} />
      <path
        d="M12 .25C2.6.25.25 2.6.25 12S2.6 23.75 12 23.75 23.75 21.4 23.75 12 21.4.25 12 .25Z"
        fill="none"
        stroke="var(--color-foreground)"
        strokeOpacity="0.12"
        strokeWidth="0.5"
      />
      <path
        d="M6.6 17.6 12 6.2l5.4 11.4"
        fill="none"
        stroke={icon.mark}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="9.8" y="13.4" width="4.4" height="1.9" rx="0.5" fill={icon.bar} />
    </svg>
  );
}
