// Remotion's bundler compiles JSX to React.createElement.
// oxlint-disable-next-line no-unused-vars
import React from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { AbsoluteFill, Easing, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';

/** AVA's tokens (packages/theme/theme.css), dark. */
export const C = {
  window: '#0c0c0d',
  panel: '#121214',
  border: '#232327',
  borderStrong: '#2f2f34',
  fg: '#ededf0',
  muted: '#8d8d97',
  faint: '#6f6f79',
  accent: '#5e6ad2',
};

export const FONT = 'Inter, ui-sans-serif, system-ui, sans-serif';

export function Fonts() {
  return (
    <style>{`@font-face { font-family: 'Inter'; src: url('${staticFile('inter.woff2')}') format('woff2'); font-weight: 100 900; }`}</style>
  );
}

/** The stage: near black, a soft glow of the accent behind the window, a faint grid. */
export function Backdrop({ children, hue = C.accent }: { children?: ReactNode; hue?: string }) {
  const frame = useCurrentFrame();
  const drift = Math.sin(frame / 90) * 4;
  return (
    <AbsoluteFill style={{ background: C.window, fontFamily: FONT, color: C.fg }}>
      <Fonts />
      <AbsoluteFill
        style={{
          background: `radial-gradient(60% 55% at ${50 + drift}% 58%, ${hue}38 0%, ${hue}10 45%, transparent 75%)`,
        }}
      />
      <AbsoluteFill
        style={{
          backgroundImage: `linear-gradient(${C.border}55 1px, transparent 1px), linear-gradient(90deg, ${C.border}55 1px, transparent 1px)`,
          backgroundSize: '48px 48px',
          maskImage: 'radial-gradient(70% 60% at 50% 50%, black, transparent)',
          WebkitMaskImage: 'radial-gradient(70% 60% at 50% 50%, black, transparent)',
          opacity: 0.5,
        }}
      />
      {children}
    </AbsoluteFill>
  );
}

/** Fades and lifts in over `duration` frames from `delay`, and out over the last frames of `outAt`. */
export function useEnter(delay = 0, outAt?: number) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame: frame - delay, fps, config: { damping: 200, mass: 0.8 } });
  const exit = outAt === undefined ? 0 : interpolate(frame, [outAt - 10, outAt], [0, 1], clamp);
  return { opacity: enter * (1 - exit), y: (1 - enter) * 24 - exit * 12 };
}

export const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;
export const ease = Easing.bezier(0.45, 0, 0.2, 1);

/**
 * The app's window: a screenshot or a clip with rounded corners, a border and a deep shadow, slowly moving through
 * `from` → `to` (scale and focus point, in % of the picture) over `frames`.
 */
export function Window({
  children,
  width,
  frames,
  from = { scale: 1, x: 50, y: 50 },
  to = from,
  style,
}: {
  children: ReactNode;
  width: number;
  frames: number;
  from?: { scale: number; x: number; y: number };
  to?: { scale: number; x: number; y: number };
  style?: CSSProperties;
}) {
  const frame = useCurrentFrame();
  const t = interpolate(frame, [0, frames], [0, 1], { ...clamp, easing: ease });
  const scale = from.scale + (to.scale - from.scale) * t;
  const x = from.x + (to.x - from.x) * t;
  const y = from.y + (to.y - from.y) * t;
  return (
    <div
      style={{
        width,
        aspectRatio: '16 / 10',
        borderRadius: 18,
        overflow: 'hidden',
        border: `1px solid ${C.borderStrong}`,
        boxShadow: `0 0 0 1px #00000080, 0 40px 120px -20px #000000e0, 0 0 80px -10px ${C.accent}30`,
        background: C.panel,
        position: 'relative',
        ...style,
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          transform: `scale(${scale})`,
          transformOrigin: `${x}% ${y}%`,
        }}
      >
        {children}
      </div>
    </div>
  );
}

export function Shot({ name }: { name: string }) {
  return (
    <Img
      src={staticFile(`shots/${name}.png`)}
      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
    />
  );
}

/** A caption above the window: a small kicker and a line. */
export function Caption({ kicker, title, outAt }: { kicker: string; title: string; outAt?: number }) {
  const a = useEnter(4, outAt);
  const b = useEnter(9, outAt);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
      <div
        style={{
          opacity: a.opacity,
          transform: `translateY(${a.y}px)`,
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '7px 16px',
          borderRadius: 999,
          border: `1px solid ${C.borderStrong}`,
          background: `${C.panel}cc`,
          color: C.muted,
          fontSize: 22,
          fontWeight: 500,
        }}
      >
        <span style={{ width: 8, height: 8, borderRadius: 8, background: C.accent }} />
        {kicker}
      </div>
      <div
        style={{
          opacity: b.opacity,
          transform: `translateY(${b.y}px)`,
          fontSize: 54,
          fontWeight: 600,
          letterSpacing: '-0.03em',
          textAlign: 'center',
        }}
      >
        {title}
      </div>
    </div>
  );
}

/** A caption on top, the window below it: one scene of a tour. */
export function Scene({
  kicker,
  title,
  frames,
  children,
  windowWidth = 1400,
  from,
  to,
}: {
  kicker: string;
  title: string;
  frames: number;
  children: ReactNode;
  windowWidth?: number;
  from?: { scale: number; x: number; y: number };
  to?: { scale: number; x: number; y: number };
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const rise = spring({ frame, fps, config: { damping: 200 } });
  const out = interpolate(frame, [frames - 10, frames], [1, 0], clamp);
  return (
    <AbsoluteFill style={{ alignItems: 'center', paddingTop: 52, gap: 40 }}>
      <Caption kicker={kicker} title={title} outAt={frames} />
      <div style={{ opacity: rise * out, transform: `translateY(${(1 - rise) * 60}px) scale(${0.96 + 0.04 * rise})` }}>
        <Window width={windowWidth} frames={frames} from={from} to={to}>
          {children}
        </Window>
      </div>
    </AbsoluteFill>
  );
}

/** AVA's mark, as the app icon. */
export function Logo({ size }: { size: number }) {
  return <Img src={staticFile('icon.png')} style={{ width: size, height: size }} />;
}
