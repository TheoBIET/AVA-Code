import { openUrl } from '@tauri-apps/plugin-opener';
import { ImageIcon } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';

import type { Banner, Project } from '@/lib/api';

import { CoverPicker } from './CoverPicker';

export const PATTERNS = ['rings', 'waves', 'dots', 'grid', 'stripes', 'plain'] as const;
export type Pattern = (typeof PATTERNS)[number];

/** Hues in OKLCH; `auto` takes one from the project id, `gray` has no chroma. */
export const COLORS: { id: string; label: string; hue: number | null }[] = [
  { id: 'auto', label: 'Automatic', hue: null },
  { id: 'gray', label: 'Gray', hue: -1 },
  { id: 'red', label: 'Red', hue: 25 },
  { id: 'orange', label: 'Orange', hue: 60 },
  { id: 'yellow', label: 'Yellow', hue: 95 },
  { id: 'green', label: 'Green', hue: 150 },
  { id: 'teal', label: 'Teal', hue: 195 },
  { id: 'blue', label: 'Blue', hue: 255 },
  { id: 'purple', label: 'Purple', hue: 300 },
  { id: 'pink', label: 'Pink', hue: 350 },
];

const DEFAULT: Banner = { kind: 'pattern', pattern: 'rings', color: 'auto' };

/**
 * The cover above a project's overview: a pattern in a colour (by default rings in a hue drawn from the project id,
 * so each project keeps its own), or an image, on a plate lit from the top left by the project's light. The art sits
 * in its own clip so the overview can slide it for parallax (`--cover-shift`). With `onChange`, hovering shows
 * "Change cover".
 */
export function ProjectBanner({
  project,
  onChange,
  pickerFooter,
  className = '',
}: {
  project: Project;
  className?: string;
  onChange?: (banner: Banner | null) => void;
  /** Under the cover picker's choices. */
  pickerFooter?: ReactNode;
}) {
  const [picking, setPicking] = useState(false);
  const banner = project.banner ?? DEFAULT;

  return (
    <div className={`group relative h-36 shrink-0 ${className}`}>
      <div className="cover-art absolute inset-0 overflow-hidden rounded-[inherit]">
        <div className="cover-shift absolute inset-x-0 -top-6 -bottom-6">
          {banner.kind === 'image' ? (
            <img src={banner.url} alt="" className="block size-full object-cover" draggable={false} />
          ) : (
            <PatternArt pattern={banner.pattern} color={banner.color} seed={project.id} className="block size-full" />
          )}
        </div>
        <span aria-hidden className="cover-light pointer-events-none absolute inset-0" />
      </div>
      {banner.kind === 'image' && banner.credit && (
        <button
          type="button"
          disabled={!banner.creditUrl}
          onClick={() => banner.creditUrl && void openUrl(banner.creditUrl)}
          className="absolute right-3 bottom-2 max-w-[50%] truncate rounded bg-black/45 px-1.5 py-0.5 text-[11px] text-white/90 opacity-0 transition-opacity duration-150 group-hover:opacity-100 enabled:hover:underline"
        >
          {banner.credit}
        </button>
      )}
      {onChange && (
        <div className="absolute top-3 right-3">
          <button
            type="button"
            aria-expanded={picking}
            onClick={() => setPicking((p) => !p)}
            className={`glass relative flex h-7 items-center gap-1.5 rounded-control px-2.5 text-[13px] text-muted transition-opacity duration-150 hover:text-foreground ${picking ? 'opacity-100' : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'}`}
          >
            <ImageIcon className="size-3.5" /> Change cover
          </button>
          {picking && (
            <CoverPicker
              seed={project.id}
              current={banner}
              onPick={(next) => onChange(next)}
              onClose={() => setPicking(false)}
              footer={pickerFooter}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** One of the patterns, drawn in SVG: the tint and the lines mix the colour into the panel, for light and dark. */
export function PatternArt({
  pattern,
  color,
  seed,
  className = '',
}: {
  pattern: string;
  color: string;
  seed: string;
  className?: string;
}) {
  const id = useId();
  const random = mulberry32(fnv1a(seed));
  random(); // The hue's draw, made by `inkFor`: the rest of the sequence stays where it was.
  const ink = inkFor(color, seed);
  const line = ink(36);

  let art = null;
  if (pattern === 'rings') {
    const cx = 200 + random() * 800;
    const cy = -40 + random() * 240;
    const step = 18 + Math.round(random() * 10);
    art = (
      <g fill="none" stroke={line} strokeWidth="1">
        {Array.from({ length: 48 }, (_, i) => (
          <circle key={i} cx={cx} cy={cy} r={20 + i * step} />
        ))}
      </g>
    );
  } else if (pattern === 'waves') {
    const phase = random() * Math.PI * 2;
    art = (
      <g fill="none" stroke={line} strokeWidth="1">
        {Array.from({ length: 14 }, (_, k) => (
          <path key={k} d={wave(-20 + k * 14, 10 + k * 0.6, 180, phase + k * 0.35)} />
        ))}
      </g>
    );
  } else if (pattern === 'dots' || pattern === 'grid' || pattern === 'stripes') {
    const tile = { dots: 20, grid: 28, stripes: 12 }[pattern];
    art = (
      <>
        <defs>
          <pattern
            id={id}
            width={tile}
            height={tile}
            patternUnits="userSpaceOnUse"
            patternTransform={pattern === 'stripes' ? 'rotate(45)' : undefined}
          >
            {pattern === 'dots' && <circle cx={tile / 2} cy={tile / 2} r="1.8" fill={ink(60)} />}
            {pattern === 'grid' && <path d={`M${tile} 0H0V${tile}`} fill="none" stroke={line} strokeWidth="1" />}
            {pattern === 'stripes' && <path d={`M0 0V${tile}`} fill="none" stroke={line} strokeWidth="1.5" />}
          </pattern>
        </defs>
        <rect width="1200" height="160" fill={`url(#${CSS.escape(id)})`} />
      </>
    );
  }

  return (
    <svg aria-hidden="true" viewBox="0 0 1200 160" preserveAspectRatio="xMidYMid slice" className={className}>
      <rect width="1200" height="160" fill={ink(14)} />
      {art}
    </svg>
  );
}

/** The colour, mixed into the panel at `share` percent: the same mix in light and dark. */
export function inkFor(color: string, seed: string): (share: number) => string {
  const choice = COLORS.find((c) => c.id === color)?.hue ?? null;
  const hue = choice ?? Math.round(mulberry32(fnv1a(seed))() * 360);
  const chroma = choice === -1 ? 0 : 0.11;
  return (share) => `color-mix(in oklch, oklch(0.62 ${chroma} ${Math.max(hue, 0)}) ${share}%, var(--color-panel))`;
}

/**
 * The project's own colour, for the window's light: its cover's hue (or the one drawn from its id), a little brighter
 * than the cover's ink so the wash reads in light and dark. A gray cover gives a quiet slate.
 */
export function projectColor(project: Pick<Project, 'id' | 'banner'>): string {
  const color = project.banner?.kind === 'pattern' ? project.banner.color : 'auto';
  const choice = COLORS.find((c) => c.id === color)?.hue ?? null;
  const hue = choice ?? Math.round(mulberry32(fnv1a(project.id))() * 360);
  return choice === -1 ? 'oklch(0.6 0.02 260)' : `oklch(0.64 0.13 ${hue})`;
}

/** A sine across the banner. */
function wave(y: number, amplitude: number, period: number, phase: number): string {
  const points: string[] = [];
  for (let x = -20; x <= 1220; x += 20) {
    points.push(`${x},${(y + amplitude * Math.sin((x / period) * Math.PI * 2 + phase)).toFixed(1)}`);
  }
  return `M${points.join('L')}`;
}

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** A small seeded random number generator: the same seed gives the same banner. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
