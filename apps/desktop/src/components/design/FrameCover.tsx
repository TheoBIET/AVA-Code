import { memo } from 'react';

import type { CanvasInk } from '@/lib/design/canvasView';
import type { Frame } from '@/lib/design/types';

/** The cover's ground, the blocks on it and the light passing over them, for the canvas's colour. */
const TONES: Record<CanvasInk['scheme'], { ground: string; block: string; light: string }> = {
  light: { ground: '#f4f4f6', block: 'rgb(22 23 26 / 0.07)', light: 'rgb(255 255 255 / 0.7)' },
  dark: { ground: '#1d1e22', block: 'rgb(255 255 255 / 0.07)', light: 'rgb(255 255 255 / 0.05)' },
  auto: {
    ground: 'color-mix(in oklab, var(--color-foreground) 5%, var(--color-panel))',
    block: 'color-mix(in oklab, var(--color-foreground) 8%, transparent)',
    light: 'color-mix(in oklab, var(--color-foreground) 5%, transparent)',
  },
};

/**
 * What a frame shows without its page, or over it until the page draws something: its last capture, else the shape of a
 * page while one is on its way, else its name. In the canvas's colour, never the white of an empty page.
 */
export const FrameCover = memo(function FrameCover({
  frame,
  thumb,
  ink,
  busy,
  leaving,
  onGone,
}: {
  frame: Frame;
  /** Its last capture; undefined while it is read. */
  thumb: string | null | undefined;
  ink: CanvasInk;
  /** Its page is on its way. */
  busy: boolean;
  /** The page under it shows: it fades, then `onGone`. */
  leaving: boolean;
  onGone: () => void;
}) {
  const tone = TONES[ink.scheme];
  const kind = thumb === undefined ? 'reading' : coverKind(thumb, busy);
  return (
    <div
      aria-hidden
      data-frame-cover={kind}
      className="pointer-events-none absolute inset-0 overflow-hidden transition-opacity duration-200 ease-out"
      style={{ background: tone.ground, opacity: leaving ? 0 : 1 }}
      onTransitionEnd={() => leaving && onGone()}
    >
      {kind === 'capture' && (
        <img src={thumb ?? ''} alt="" draggable={false} className="block size-full object-cover object-top-left" />
      )}
      {kind === 'skeleton' && (
        <>
          <PageShape width={frame.width} height={frame.height} block={tone.block} />
          {!leaving && (
            <div
              className="absolute inset-0 motion-reduce:hidden"
              style={{
                transform: 'translateX(-100%)',
                background: `linear-gradient(90deg, transparent, ${tone.light}, transparent)`,
                animation: 'ava-shimmer 2.2s var(--ease-out-soft) infinite',
              }}
            />
          )}
        </>
      )}
      {kind === 'name' && (
        <div className="grid size-full place-items-center" style={{ color: ink.muted }}>
          <div className="flex flex-col items-center" style={{ gap: frame.width / 60 }}>
            <span style={{ fontSize: Math.max(18, frame.width / 22), fontWeight: 600, color: ink.text }}>
              {frame.name}
            </span>
            <span style={{ fontSize: Math.max(13, frame.width / 48) }}>{frame.url}</span>
          </div>
        </div>
      )}
    </div>
  );
});

function coverKind(thumb: string | null, busy: boolean): 'capture' | 'skeleton' | 'name' {
  if (thumb) return 'capture';
  return busy ? 'skeleton' : 'name';
}

/** How many cards a row of a page this wide holds. */
function columns(width: number): number {
  if (width < 600) return 1;
  return width < 1000 ? 2 : 3;
}

/** The shape of a page at the frame's own scale: a bar, a heading with its text, then rows of cards to the bottom. */
function PageShape({ width, height, block }: { width: number; height: number; block: string }) {
  const phone = width < 600;
  const side = phone ? 20 : Math.max(32, width * 0.08);
  const cards = columns(width);
  const rows = Math.min(12, Math.max(1, Math.ceil((height - 420) / 300)));
  const bar = (w: number | string, h: number) => (
    <div className="shrink-0" style={{ width: w, height: h, borderRadius: Math.min(h / 2, 10), background: block }} />
  );
  return (
    <div className="flex flex-col" style={{ padding: `0 ${side}px`, gap: phone ? 36 : 56 }}>
      <div className="flex items-center" style={{ height: phone ? 64 : 80, gap: 24 }}>
        {bar(phone ? 96 : 128, 20)}
        <div className="flex-1" />
        {!phone && [72, 88, 64].map((w) => <div key={w}>{bar(w, 12)}</div>)}
        {bar(phone ? 32 : 112, phone ? 32 : 36)}
      </div>
      <div className="flex flex-col" style={{ gap: 16 }}>
        {bar(phone ? '88%' : '52%', phone ? 32 : 48)}
        {bar(phone ? '62%' : '36%', phone ? 32 : 48)}
        <div style={{ height: 4 }} />
        {bar(phone ? '94%' : '44%', 14)}
        {bar(phone ? '70%' : '32%', 14)}
      </div>
      <div className="grid" style={{ gridTemplateColumns: `repeat(${cards}, minmax(0, 1fr))`, gap: phone ? 24 : 32 }}>
        {Array.from({ length: rows * cards }, (_, i) => (
          <div key={i} className="flex flex-col" style={{ gap: 14 }}>
            <div style={{ height: 180, borderRadius: 14, background: block }} />
            {bar(`${70 - ((i * 13) % 25)}%`, 16)}
            {bar(`${50 - ((i * 17) % 20)}%`, 12)}
          </div>
        ))}
      </div>
    </div>
  );
}
