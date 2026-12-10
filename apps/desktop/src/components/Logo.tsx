import { useId } from 'react';

import { useAppearance } from '@/lib/appearance';
import { useResolvedAppIcon } from '@/lib/appIcon';

const SQUIRCLE = 'M12 0C2.4 0 0 2.4 0 12s2.4 12 12 12 12-2.4 12-12S21.6 0 12 0Z';
const SQUIRCLE_EDGE = 'M12 .25C2.6.25.25 2.6.25 12S2.6 23.75 12 23.75 23.75 21.4 23.75 12 21.4.25 12 .25Z';
const CIRCLE = 'M12 0a12 12 0 1 0 0 24a12 12 0 1 0 0-24Z';
const CIRCLE_EDGE = 'M12 .25a11.75 11.75 0 1 0 0 23.5a11.75 11.75 0 1 0 0-23.5Z';

/**
 * The AVA Code mark: an "A" drawn as a prompt caret, its crossbar a text cursor, on the app icon picked in Settings ›
 * Appearance: a gradient, or an image ground (a gallery picture, one generated with Codex) under a white mark. Same
 * drawing as `brand/logo.svg`, in AVA's squircle, the shape of icons inside the app, or `round` (the Home button, so
 * it never reads as one more project).
 */
export function Logo({ className = '', round = false }: { className?: string; round?: boolean }) {
  const [appearance] = useAppearance();
  const icon = useResolvedAppIcon(appearance.appIcon);
  const id = useId();
  const ground = `${id}-ground`;
  const clip = `${id}-clip`;
  const shape = round ? CIRCLE : SQUIRCLE;
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={ground} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={icon.ground[0]} />
          <stop offset="1" stopColor={icon.ground[1]} />
        </linearGradient>
        <clipPath id={clip}>
          <path d={shape} />
        </clipPath>
      </defs>
      {icon.image ? (
        <image
          href={icon.image}
          width="24"
          height="24"
          preserveAspectRatio="xMidYMid slice"
          clipPath={`url(#${clip})`}
        />
      ) : (
        <path d={shape} fill={`url(#${ground})`} />
      )}
      <path
        d={round ? CIRCLE_EDGE : SQUIRCLE_EDGE}
        fill="none"
        stroke="var(--color-foreground)"
        strokeOpacity="0.12"
        strokeWidth="0.5"
      />
      {/* On a picture, a soft shadow under the mark so it reads on any ground. */}
      <g style={icon.image ? { filter: 'drop-shadow(0 0.25px 0.5px rgb(0 0 0 / 0.45))' } : undefined}>
        <path
          d="M6.6 17.6 12 6.2l5.4 11.4"
          fill="none"
          stroke={icon.mark}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <rect x="9.8" y="13.4" width="4.4" height="1.9" rx="0.5" fill={icon.bar} />
      </g>
    </svg>
  );
}
