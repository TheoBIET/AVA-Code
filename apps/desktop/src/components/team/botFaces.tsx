import type { ReactNode } from 'react';

import { COLORS } from '../ProjectBanner';

/**
 * Bots' drawn faces, made here from a seed, in the spirit of DiceBear: the same style and seed always give the same
 * face, so a bot stores only `<style>:<seed>` (the backend checks the styles against `bots::AVATAR_STYLES`). Faces
 * take the bot's colour, mixed into the panel like the project covers, so they sit in both themes.
 */
export const FACE_STYLES = ['bot', 'face', 'pixel', 'shapes'] as const;
export type FaceStyle = (typeof FACE_STYLES)[number];

export const FACE_LABEL: Record<FaceStyle, string> = {
  bot: 'Robot',
  face: 'Person',
  pixel: 'Pixels',
  shapes: 'Shapes',
};

/** A drawn face's style and seed, or null for the emoji or an image. */
export function parseFace(avatar: string): { style: FaceStyle; seed: string } | null {
  const at = avatar.indexOf(':');
  if (at < 0) return null;
  const style = FACE_STYLES.find((s) => s === avatar.slice(0, at));
  const seed = avatar.slice(at + 1);
  return style && seed && !avatar.startsWith('data:') ? { style, seed } : null;
}

/** A new seed: a few random letters. */
export function newSeed(): string {
  return Math.random().toString(36).slice(2, 8);
}

/** The avatar of a bot shown as its emoji (`bots::EMOJI_AVATAR`). */
export const EMOJI_AVATAR = 'emoji';

/**
 * The robot face a bot without an avatar gets, drawn from its id: the same as `bots::default_face`, so the demo and
 * a bot not yet saved show the face AVA gives it.
 */
export function defaultFace(key: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(key)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  let seed = '';
  for (let i = 0; i < 6; i++) {
    seed += (hash % 36).toString(36);
    hash = Math.floor(hash / 36);
  }
  return `bot:${seed}`;
}

// Eyes and pupils stay light and dark in both themes, as on a sticker.
const LIGHT = 'oklch(0.98 0 0)';
const DARK = 'oklch(0.22 0.01 270)';
const SKIN = 'oklch(0.9 0.035 65)';
const HAIR: [string, ...string[]] = [
  'oklch(0.28 0.03 50)',
  'oklch(0.2 0.01 270)',
  'oklch(0.62 0.1 75)',
  'oklch(0.45 0.11 40)',
];

export function BotFace({ style, seed, color, size }: { style: FaceStyle; seed: string; color: string; size: number }) {
  const random = rng(`${style}:${seed}`);
  const ink = palette(color, seed);
  const draw: Record<FaceStyle, () => ReactNode> = {
    bot: () => robot(random, ink),
    face: () => person(random, ink),
    pixel: () => pixels(random, ink),
    shapes: () => shapes(random, ink),
  };
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden className="block">
      <rect width="64" height="64" fill={ink.ground} />
      {draw[style]()}
    </svg>
  );
}

type Ink = { ground: string; soft: string; main: string; deep: string };

/** The main colour of a face in the bot's colour: the picker's swatches show it, so they match the faces. */
export function faceColor(color: string): string {
  return palette(color, color).main;
}

function palette(color: string, seed: string): Ink {
  const choice = COLORS.find((c) => c.id === color)?.hue ?? null;
  const hue = choice ?? Math.round(rng(seed)() * 360);
  const chroma = choice === -1 ? 0 : 0.12;
  const base = `oklch(0.64 ${chroma} ${Math.max(hue, 0)})`;
  return {
    ground: `color-mix(in oklch, ${base} 24%, var(--color-panel))`,
    soft: `color-mix(in oklch, ${base} 50%, var(--color-panel))`,
    main: base,
    deep: `color-mix(in oklch, ${base} 55%, ${DARK})`,
  };
}

function robot(r: () => number, ink: Ink): ReactNode {
  const w = 36 + Math.round(r() * 8);
  const h = 28 + Math.round(r() * 6);
  const x = 32 - w / 2;
  const y = 22;
  const radius = pick(r, [4, 7, 11]);
  const eyeY = y + h * 0.42;
  const mouthY = y + h * 0.76;
  const eyes = pick(r, ['round', 'square', 'visor', 'single'] as const);
  const mouth = pick(r, ['line', 'grid', 'smile', 'dots'] as const);
  const look = (r() - 0.5) * 2.4;
  return (
    <>
      {r() < 0.75 ? (
        <>
          <rect x="31" y="13" width="2.4" height="10" fill={ink.deep} />
          <circle cx="32.2" cy="12" r="3.4" fill={ink.main} />
        </>
      ) : (
        <rect x={32 - w / 4} y="18" width={w / 2} height="6" rx="2" fill={ink.deep} />
      )}
      {r() < 0.6 && (
        <>
          <rect x={x - 4} y={y + h / 2 - 5} width="5" height="10" rx="1.5" fill={ink.deep} />
          <rect x={x + w - 1} y={y + h / 2 - 5} width="5" height="10" rx="1.5" fill={ink.deep} />
        </>
      )}
      <rect x={x} y={y} width={w} height={h} rx={radius} fill={ink.main} />
      {eyes === 'round' &&
        [-8, 8].map((dx) => (
          <g key={dx}>
            <circle cx={32 + dx} cy={eyeY} r="5" fill={LIGHT} />
            <circle cx={32 + dx + look} cy={eyeY} r="2.3" fill={DARK} />
          </g>
        ))}
      {eyes === 'square' &&
        [-8, 8].map((dx) => (
          <g key={dx}>
            <rect x={32 + dx - 4.5} y={eyeY - 4.5} width="9" height="9" rx="2" fill={LIGHT} />
            <rect x={32 + dx - 2 + look} y={eyeY - 2} width="4" height="4" fill={DARK} />
          </g>
        ))}
      {eyes === 'visor' && (
        <>
          <rect x={x + 5} y={eyeY - 5} width={w - 10} height="10" rx="5" fill={DARK} />
          <circle cx={26 + look} cy={eyeY} r="2.2" fill={ink.soft} />
          <circle cx={38 + look} cy={eyeY} r="2.2" fill={ink.soft} />
        </>
      )}
      {eyes === 'single' && (
        <>
          <circle cx="32" cy={eyeY} r="7" fill={LIGHT} />
          <circle cx={32 + look * 1.5} cy={eyeY} r="3.2" fill={DARK} />
        </>
      )}
      {mouth === 'line' && <rect x="26" y={mouthY - 1.2} width="12" height="2.6" rx="1.3" fill={DARK} />}
      {mouth === 'grid' && (
        <>
          <rect x="25" y={mouthY - 3} width="14" height="6" rx="1.5" fill={LIGHT} />
          {[29.5, 34].map((gx) => (
            <rect key={gx} x={gx} y={mouthY - 3} width="1.2" height="6" fill={DARK} />
          ))}
        </>
      )}
      {mouth === 'smile' && (
        <path
          d={`M26 ${mouthY - 2} Q32 ${mouthY + 3.5} 38 ${mouthY - 2}`}
          fill="none"
          stroke={DARK}
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      )}
      {mouth === 'dots' && [27, 32, 37].map((dx) => <circle key={dx} cx={dx} cy={mouthY} r="1.5" fill={DARK} />)}
    </>
  );
}

function person(r: () => number, ink: Ink): ReactNode {
  const hair = pick(r, HAIR);
  const cut = pick(r, ['short', 'side', 'bun', 'long', 'curly', 'none'] as const);
  const eyes = pick(r, ['dots', 'happy', 'glasses'] as const);
  const mouth = pick(r, ['smile', 'flat', 'open'] as const);
  const cap = <path d="M16.5 32 A15.5 15.5 0 0 1 47.5 32 Q41 22 31 24 Q22 26 16.5 32 Z" fill={hair} key="cap" />;
  return (
    <>
      {cut === 'long' && <rect x="14.5" y="24" width="35" height="30" rx="11" fill={hair} />}
      <path d="M8 64 Q8 47 32 47 Q56 47 56 64 Z" fill={ink.main} />
      <rect x="28" y="42" width="8" height="8" rx="3" fill={SKIN} />
      <circle cx="32" cy="32" r="15" fill={SKIN} />
      {(cut === 'short' || cut === 'long' || cut === 'bun') && cap}
      {cut === 'bun' && <circle cx="32" cy="14.5" r="5.5" fill={hair} />}
      {cut === 'side' && <path d="M16.5 34 A15.5 15.5 0 0 1 47.5 30 Q44 23 35 22.5 Q29 30 16.5 34 Z" fill={hair} />}
      {cut === 'curly' &&
        [200, 225, 250, 275, 300, 325, 350].map((deg) => {
          const a = (deg * Math.PI) / 180;
          return <circle key={deg} cx={32 + Math.cos(a) * 14} cy={31 + Math.sin(a) * 13} r="5" fill={hair} />;
        })}
      {eyes === 'dots' && [-5.5, 5.5].map((dx) => <circle key={dx} cx={32 + dx} cy="33" r="1.8" fill={DARK} />)}
      {eyes === 'happy' &&
        [-5.5, 5.5].map((dx) => (
          <path
            key={dx}
            d={`M${29.5 + dx} 34 Q${32 + dx} 31 ${34.5 + dx} 34`}
            fill="none"
            stroke={DARK}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        ))}
      {eyes === 'glasses' && (
        <>
          {[-5.5, 5.5].map((dx) => (
            <g key={dx}>
              <circle cx={32 + dx} cy="33" r="4" fill="none" stroke={DARK} strokeWidth="1.4" />
              <circle cx={32 + dx} cy="33" r="1.4" fill={DARK} />
            </g>
          ))}
          <path d="M30 33 L34 33" stroke={DARK} strokeWidth="1.4" />
        </>
      )}
      {r() < 0.5 && [-9, 9].map((dx) => <circle key={dx} cx={32 + dx} cy="38" r="2.2" fill={ink.soft} />)}
      {mouth === 'smile' && (
        <path d="M28.5 39.5 Q32 43 35.5 39.5" fill="none" stroke={DARK} strokeWidth="1.6" strokeLinecap="round" />
      )}
      {mouth === 'flat' && <path d="M29.5 40.5 L34.5 40.5" stroke={DARK} strokeWidth="1.6" strokeLinecap="round" />}
      {mouth === 'open' && <ellipse cx="32" cy="40.5" rx="2.2" ry="1.8" fill={DARK} />}
    </>
  );
}

function pixels(r: () => number, ink: Ink): ReactNode {
  const cells: ReactNode[] = [];
  let count = 0;
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 3; col++) {
      if (r() < 0.5) continue;
      count++;
      const fill = r() < 0.2 ? ink.deep : ink.main;
      for (const c of col === 2 ? [2] : [col, 4 - col]) {
        cells.push(<rect key={`${row}-${c}`} x={12 + c * 8} y={12 + row * 8} width="8" height="8" fill={fill} />);
      }
    }
  }
  // A face needs something on it: a nearly empty draw gets a middle column.
  if (count < 4) {
    for (let row = 1; row < 4; row++) {
      cells.push(<rect key={`m-${row}`} x="28" y={12 + row * 8} width="8" height="8" fill={ink.main} />);
    }
  }
  return cells;
}

function shapes(r: () => number, ink: Ink): ReactNode {
  const at = () => 14 + r() * 36;
  const turn = Math.round(r() * 90);
  return (
    <>
      <circle cx={at()} cy={at()} r={14 + r() * 8} fill={ink.soft} />
      <rect
        x="-11"
        y="-11"
        width="22"
        height="22"
        rx="3"
        fill={ink.main}
        transform={`translate(${at()} ${at()}) rotate(${turn})`}
      />
      <path
        d="M0 -12 L11 8 L-11 8 Z"
        fill={ink.deep}
        transform={`translate(${at()} ${at()}) rotate(${Math.round(r() * 120)})`}
      />
    </>
  );
}

function pick<T>(random: () => number, list: readonly [T, ...T[]]): T {
  return list[Math.floor(random() * list.length)] ?? list[0];
}

/** A small seeded random number generator (FNV-1a into mulberry32): the same text gives the same draws. */
function rng(text: string): () => number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  let a = hash >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
