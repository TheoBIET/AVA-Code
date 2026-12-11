// Remotion's bundler compiles JSX to React.createElement.
// oxlint-disable-next-line no-unused-vars
import React from 'react';
import { AbsoluteFill, interpolate, OffthreadVideo, Sequence, staticFile, useCurrentFrame } from 'remotion';

import { Backdrop, C, clamp, ease, Fonts, FONT, glass, Logo, Scene, Shot, useEnter, Window } from './ui';

export const FPS = 30;

/** The scenes of the tour, in order: what the website's hero video and the README's GIF show. */
const TOUR = [
  {
    kicker: 'Home',
    title: 'Every agent, across every project',
    frames: 120,
    body: <Shot name="home" />,
    from: { scale: 1.02, x: 30, y: 20 },
    to: { scale: 1.16, x: 30, y: 15 },
  },
  {
    kicker: 'Board',
    title: 'A board your agents read and move',
    frames: 120,
    body: <Shot name="board" />,
    // The board is shot wide, every column showing: closer in, so its cards read as large as the other views.
    from: { scale: 1.28, x: 20, y: 5 },
    to: { scale: 1.28, x: 80, y: 5 },
  },
  {
    kicker: 'Tasks',
    title: 'Sub-tasks, blockers, people and bots',
    frames: 105,
    body: <Shot name="task" />,
    from: { scale: 1, x: 50, y: 40 },
    to: { scale: 1.15, x: 45, y: 30 },
  },
  {
    kicker: 'Sessions',
    title: 'A worktree per task, an agent in each',
    frames: 300,
    body: <OffthreadVideo src={staticFile('clips/terminal.mp4')} startFrom={20} muted />,
    // The terminal fills the left of the window: close in from there, so no line loses its start.
    from: { scale: 1, x: 20, y: 30 },
    to: { scale: 1.22, x: 20, y: 30 },
  },
  {
    kicker: 'Chat',
    title: 'The agent as a chat, its tools folded',
    frames: 105,
    body: <Shot name="chat" />,
    from: { scale: 1.02, x: 50, y: 30 },
    to: { scale: 1.2, x: 55, y: 30 },
  },
  {
    kicker: 'Code',
    title: 'The code, right next to the agent',
    frames: 105,
    body: <Shot name="code" />,
    from: { scale: 1.15, x: 35, y: 30 },
    to: { scale: 1.02, x: 50, y: 40 },
  },
  {
    kicker: 'Team',
    title: 'A team of bots for every project',
    frames: 105,
    body: <Shot name="team" />,
    from: { scale: 1, x: 50, y: 40 },
    to: { scale: 1.15, x: 40, y: 30 },
  },
] as const;

const INTRO = 75;
const OUTRO = 90;
export const TOUR_FRAMES = INTRO + TOUR.reduce((n, s) => n + s.frames, 0) + OUTRO;

function Title({ line, outAt }: { line: string; outAt?: number }) {
  const logo = useEnter(0, outAt);
  const name = useEnter(6, outAt);
  const tag = useEnter(12, outAt);
  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', gap: 28 }}>
      <div style={{ opacity: logo.opacity, transform: `translateY(${logo.y}px)` }}>
        <Logo size={150} />
      </div>
      <div
        style={{
          opacity: name.opacity,
          transform: `translateY(${name.y}px)`,
          fontSize: 92,
          fontWeight: 600,
          letterSpacing: '-0.035em',
        }}
      >
        AVA Code
      </div>
      <div style={{ opacity: tag.opacity, transform: `translateY(${tag.y}px)`, fontSize: 36, color: C.muted }}>
        {line}
      </div>
    </AbsoluteFill>
  );
}

/** The whole tour: title, the scenes, and the download line. 1920×1200. */
export function Tour() {
  let at = INTRO;
  return (
    <Backdrop>
      <Sequence durationInFrames={INTRO}>
        <Title line="Run your projects with coding agents." outAt={INTRO} />
      </Sequence>
      {TOUR.map((scene) => {
        const from = at;
        at += scene.frames;
        return (
          <Sequence key={scene.kicker} from={from} durationInFrames={scene.frames}>
            <Scene kicker={scene.kicker} title={scene.title} frames={scene.frames} from={scene.from} to={scene.to}>
              {scene.body}
            </Scene>
          </Sequence>
        );
      })}
      <Sequence from={at} durationInFrames={OUTRO}>
        <Title line="For Claude Code and Codex · macOS" />
      </Sequence>
    </Backdrop>
  );
}

/** One clip in the window, no caption, slowly closing in: for the README. 1600×1000. */
export function Clip({ src, frames, startFrom = 0 }: { src: string; frames: number; startFrom?: number }) {
  return (
    <Backdrop>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
        <Window width={1480} frames={frames} from={{ scale: 1, x: 20, y: 30 }} to={{ scale: 1.2, x: 20, y: 30 }}>
          <OffthreadVideo src={staticFile(src)} startFrom={startFrom} muted />
        </Window>
      </AbsoluteFill>
    </Backdrop>
  );
}

/** The board panned from the backlog to what is in testing. 1600×1000. */
export function BoardPan({ frames }: { frames: number }) {
  return (
    <Backdrop>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
        <Window width={1480} frames={frames} from={{ scale: 1.35, x: 15, y: 5 }} to={{ scale: 1.35, x: 85, y: 5 }}>
          <Shot name="board" />
        </Window>
      </AbsoluteFill>
    </Backdrop>
  );
}

/** A still for the website's social card: the home in its window, the name above. 1200×630. */
export function Card() {
  return (
    <Backdrop>
      <AbsoluteFill style={{ alignItems: 'center', paddingTop: 56, gap: 36 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
          <Logo size={64} />
          <div style={{ fontSize: 52, fontWeight: 600, letterSpacing: '-0.035em' }}>AVA Code</div>
          <div style={{ fontSize: 30, color: C.muted, marginLeft: 8 }}>Run your projects with coding agents.</div>
        </div>
        {/* Overflows the card's foot rather than shrinking into it: the app shows from its top. */}
        <Window width={1000} frames={1} style={{ flexShrink: 0 }}>
          <Shot name="home" />
        </Window>
      </AbsoluteFill>
    </Backdrop>
  );
}

/** The screen alone, filling the frame, moving from `from` to `to`: the website puts it in a window of its own. */
function Bare({
  frames,
  from,
  to,
  children,
}: {
  frames: number;
  from: { scale: number; x: number; y: number };
  to: { scale: number; x: number; y: number };
  children: React.ReactNode;
}) {
  const frame = useCurrentFrame();
  const t = interpolate(frame, [0, frames], [0, 1], { ...clamp, easing: ease });
  const scale = from.scale + (to.scale - from.scale) * t;
  const x = from.x + (to.x - from.x) * t;
  const y = from.y + (to.y - from.y) * t;
  const fade = interpolate(frame, [0, 8, frames - 8, frames], [0, 1, 1, 0], clamp);
  return (
    <AbsoluteFill style={{ opacity: fade }}>
      <AbsoluteFill style={{ transform: `scale(${scale})`, transformOrigin: `${x}% ${y}%` }}>{children}</AbsoluteFill>
    </AbsoluteFill>
  );
}

/** A caption chip over the bottom of the screen. */
function Chip({ kicker, title, frames }: { kicker: string; title: string; frames: number }) {
  const a = useEnter(6, frames);
  return (
    <AbsoluteFill style={{ justifyContent: 'flex-end', alignItems: 'center', paddingBottom: 56 }}>
      <div
        style={{
          opacity: a.opacity,
          transform: `translateY(${a.y}px)`,
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          padding: '14px 24px',
          borderRadius: 16,
          ...glass,
          fontFamily: FONT,
          fontSize: 28,
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 10, color: C.muted, fontWeight: 500 }}>
          <span style={{ width: 9, height: 9, borderRadius: 3, background: C.accent }} />
          {kicker}
        </span>
        <span style={{ color: C.fg, fontWeight: 600, letterSpacing: '-0.02em' }}>{title}</span>
      </div>
    </AbsoluteFill>
  );
}

export const SCREEN_TOUR_FRAMES = TOUR.reduce((n, s) => n + s.frames, 0);

/** The tour without frame or titles, for the website's hero window. 1440×900. */
export function ScreenTour() {
  let at = 0;
  return (
    <AbsoluteFill style={{ background: C.plate }}>
      <Fonts />
      {TOUR.map((scene) => {
        const from = at;
        at += scene.frames;
        return (
          <Sequence key={scene.kicker} from={from} durationInFrames={scene.frames}>
            <Bare frames={scene.frames} from={scene.from} to={scene.to}>
              {scene.body}
            </Bare>
            <Chip kicker={scene.kicker} title={scene.title} frames={scene.frames} />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
}

/** One clip filling the frame, slowly closing in: for the website. 1440×900. */
export function ScreenClip({ src, frames, startFrom = 0 }: { src: string; frames: number; startFrom?: number }) {
  return (
    <AbsoluteFill style={{ background: C.plate }}>
      <Bare frames={frames + 8} from={{ scale: 1, x: 20, y: 30 }} to={{ scale: 1.2, x: 20, y: 30 }}>
        <OffthreadVideo src={staticFile(src)} startFrom={startFrom} muted />
      </Bare>
    </AbsoluteFill>
  );
}
