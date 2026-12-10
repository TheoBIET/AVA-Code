// Remotion's bundler compiles JSX to React.createElement.
// oxlint-disable-next-line no-unused-vars
import React from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { AbsoluteFill, Easing, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';

/** AVA's tokens (packages/theme/theme.css, DESIGN.md), dark: graphite ground, plates, iris. */
export const C = {
  ground: '#0f1013',
  plate: '#17181c',
  line: 'rgb(255 255 255 / 0.07)',
  lineStrong: 'rgb(255 255 255 / 0.12)',
  fg: '#ececef',
  muted: '#a2a3ac',
  faint: '#84858e',
  accent: '#5a5fe4',
  /** The window's light on Home: the project light of DESIGN.md. */
  iris: '#6e73f0',
};

export const FONT = 'Geist, ui-sans-serif, system-ui, sans-serif';

export function Fonts() {
  return (
    <style>{`@font-face { font-family: 'Geist'; src: url('${staticFile('geist.woff2')}') format('woff2'); font-weight: 100 900; }`}</style>
  );
}

/** Glass for what floats over the picture (captions): a tint, frost and a rim lit from the top left. */
export const glass: CSSProperties = {
  background: 'linear-gradient(180deg, rgb(255 255 255 / 0.05), transparent 60%), rgb(30 31 37 / 0.72)',
  backdropFilter: 'blur(28px) saturate(170%)',
  boxShadow: `inset 0 1px 0 rgb(255 255 255 / 0.14), inset 0 0 0 1px ${C.line}, 0 18px 40px -14px rgb(0 0 0 / 0.6)`,
};

/** The stage: AVA's graphite ground, washed from the top left by the project's light, as the app's window is. */
export function Backdrop({ children, hue = C.iris }: { children?: ReactNode; hue?: string }) {
  const frame = useCurrentFrame();
  const drift = Math.sin(frame / 120) * 3;
  return (
    <AbsoluteFill style={{ background: C.ground, fontFamily: FONT, color: C.fg }}>
      <Fonts />
      <AbsoluteFill
        style={{
          background: [
            `radial-gradient(60% 70% at ${-4 + drift}% -8%, color-mix(in oklab, ${hue} 40%, transparent), transparent 70%)`,
            `radial-gradient(46% 40% at ${38 + drift}% -18%, color-mix(in oklab, ${hue} 18%, transparent), transparent 72%)`,
          ].join(', '),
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
        boxShadow: `0 0 0 1px ${C.lineStrong}, 0 2px 2px rgb(0 0 0 / 0.3), 0 40px 110px -30px rgb(0 0 0 / 0.85)`,
        background: C.plate,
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
          ...glass,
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
          letterSpacing: '-0.032em',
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
