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
        <Title line="For Claude Code, Codex, OpenCode and more · macOS" />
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

/** A moment of a demo clip: seconds into the recording, a moment capture marked, or a mark and seconds after it. */
type At = number | string | readonly [mark: string, after: number];
/** Where the camera is from `at`: zoomed `scale` times on the point (`x`, `y`, in % of the screen), over `move` s. */
type Shot = { at: At; scale: number; x: number; y: number; move?: number };
/** A caption over the bottom of the screen, from one moment to another. */
type Line = { from: At; to: At; kicker: string; title: string };
type DemoScript = { camera: Shot[]; captions: Line[] };

/** What a recording's JSON says (capture.mjs): its length and the moments its job marked, in seconds. */
export type Marks = { duration: number; marks: Record<string, number> };

const wide = (at: At): Shot => ({ at, scale: 1, x: 50, y: 50 });

/**
 * The website's end-to-end clips: the captions and the camera of each recording of `capture.mjs`'s `demo-*` jobs,
 * timed on the moments it marked. Points are in % of the screen.
 */
export const DEMOS: Record<string, DemoScript> = {
  'demo-board-to-agents': {
    camera: [
      wide(0),
      { at: 'newTask', scale: 1.3, x: 42, y: 72 },
      { at: ['open', 0.6], scale: 1.12, x: 50, y: 40 },
      { at: ['assign', 0.4], scale: 1.3, x: 72, y: 36 },
      { at: ['assigned', 1.2], scale: 1.12, x: 50, y: 40 },
      { at: ['board', 0.5], scale: 1.25, x: 62, y: 28 },
      { at: ['session', 0.9], scale: 1.15, x: 25, y: 15 },
      { at: ['back', 0.9], scale: 1.3, x: 95, y: 20 },
      { at: ['card', 0.6], scale: 1.12, x: 50, y: 40 },
    ],
    captions: [
      { from: ['newTask', 0.2], to: 'open', kicker: 'Board', title: 'Write the task' },
      { from: ['assign', 0.2], to: ['assigned', 0.6], kicker: 'Board', title: 'Give it to an agent' },
      {
        from: ['assigned', 0.8],
        to: ['session', 0.8],
        kicker: 'Orchestrator',
        title: 'It starts the Developer in a worktree of its own',
      },
      { from: ['session', 1], to: ['back', 0.8], kicker: 'Session', title: 'It works, tests and opens a pull request' },
      { from: ['back', 1], to: 'end', kicker: 'Board', title: 'Back on the board, ready for review' },
    ],
  },
  'demo-orchestrator': {
    camera: [
      wide(0),
      { at: 'ask', scale: 1.3, x: 20, y: 20 },
      { at: ['asked', 7.4], scale: 1.15, x: 5, y: 35 },
      { at: ['board', 0.8], scale: 1.2, x: 60, y: 30 },
      { at: ['team', 1.2], scale: 1, x: 50, y: 50 },
      { at: ['team', 2.4], scale: 1.25, x: 50, y: 30 },
    ],
    captions: [
      { from: ['ask', 0.2], to: 'asked', kicker: 'Orchestrator', title: 'Give the project’s orchestrator work' },
      { from: ['asked', 0.4], to: ['asked', 7.2], kicker: 'Orchestrator', title: 'It reads the board and the team' },
      {
        from: ['asked', 7.4],
        to: ['board', 0.6],
        kicker: 'Team',
        title: 'Three members start, each in its own worktree',
      },
      { from: ['board', 0.9], to: ['team', 1], kicker: 'Board', title: 'Their tasks move as they work' },
      { from: ['team', 1.4], to: 'end', kicker: 'Home', title: 'Every agent at work, across projects' },
    ],
  },
  'demo-chat': {
    camera: [
      wide(0),
      { at: 'ask', scale: 1.3, x: 45, y: 80 },
      { at: ['asked', 0.4], scale: 1.25, x: 55, y: 15 },
      { at: 'follow', scale: 1.25, x: 45, y: 80 },
      { at: ['followed', 0.6], scale: 1.25, x: 55, y: 45 },
      { at: ['config', 0.8], scale: 1, x: 50, y: 50 },
      { at: ['config', 1.8], scale: 1.5, x: 80, y: 45 },
    ],
    captions: [
      { from: ['ask', 0.2], to: 'asked', kicker: 'Chat', title: 'Ask your own agent about every project' },
      { from: ['asked', 0.5], to: 'follow', kicker: 'Chat', title: 'It reads every board and the team’s messages' },
      {
        from: ['follow', 0.3],
        to: ['config', 0.8],
        kicker: 'Chat',
        title: 'It hands out the work and starts the members',
      },
      { from: ['config', 1], to: 'end', kicker: 'Automations', title: 'And runs on a schedule, headless' },
    ],
  },
  'demo-code-ctrlk': {
    camera: [
      wide(0),
      { at: 'select', scale: 1.4, x: 40, y: 62 },
      { at: ['diff', 0.3], scale: 1.3, x: 40, y: 30 },
      { at: ['commit', 0.3], scale: 1, x: 50, y: 50 },
      { at: ['commit', 1.4], scale: 1.6, x: 94, y: 18 },
    ],
    captions: [
      { from: ['select', 0.2], to: 'ctrlk', kicker: 'Code', title: 'A full editor, next to the agents' },
      { from: 'ctrlk', to: 'diff', kicker: 'Ctrl+K', title: 'Say what to change, accept the diff' },
      { from: ['diff', 0.3], to: 'commit', kicker: 'Claude Code', title: 'Its edits come as a diff to review' },
      { from: ['commit', 0.3], to: 'end', kicker: 'Source control', title: 'An agent writes the commit message' },
    ],
  },
  'demo-memory-skills': {
    camera: [
      wide(0),
      { at: ['graph', 0.5], scale: 1.3, x: 45, y: 52 },
      { at: ['note', 0.5], scale: 1.2, x: 55, y: 20 },
      { at: ['skills', 1.2], scale: 1, x: 50, y: 50 },
      { at: ['skills', 2.4], scale: 1.25, x: 55, y: 45 },
      { at: ['mcp', 0.8], scale: 1.2, x: 55, y: 35 },
    ],
    captions: [
      { from: 0.4, to: 'graph', kicker: 'Memory', title: 'One memory every agent shares' },
      { from: ['graph', 0.3], to: 'note', kicker: 'Memory', title: 'An Obsidian vault your agent keeps tidy' },
      { from: ['note', 0.3], to: ['skills', 1.2], kicker: 'Memory', title: 'Agents write down what they learn' },
      { from: ['skills', 1.5], to: 'mcp', kicker: 'Harness', title: 'Skills that teach them the project' },
      { from: ['mcp', 0.6], to: 'end', kicker: 'Harness', title: 'The board, the editor and your tools, as MCP' },
    ],
  },
  'demo-built-with-ava': {
    camera: [
      wide(0),
      { at: 0.6, scale: 1.25, x: 55, y: 15, move: 1.6 },
      { at: ['task', 0.6], scale: 1.12, x: 50, y: 35 },
      { at: ['releases', 0.9], scale: 1, x: 50, y: 50 },
      { at: ['releases', 1.8], scale: 1.3, x: 40, y: 25 },
      { at: ['notes', 0.8], scale: 1, x: 50, y: 50 },
      { at: ['notes', 3.6], scale: 1.25, x: 55, y: 40 },
    ],
    captions: [
      { from: 0.4, to: 'task', kicker: 'AVA Code', title: 'Built with AVA Code' },
      {
        from: ['task', 0.5],
        to: ['releases', 0.8],
        kicker: 'Board',
        title: 'Its agents take their work from this board',
      },
      { from: ['releases', 1], to: ['notes', 0.8], kicker: 'Releases', title: 'An experimental build every few hours' },
      { from: ['notes', 1], to: 'end', kicker: 'Patch notes', title: 'What they shipped, in the app' },
    ],
  },
};

const secondsOf = (at: At, marks: Record<string, number>) => {
  if (typeof at === 'number') return at;
  if (typeof at === 'string') return marks[at] ?? 0;
  return (marks[at[0]] ?? 0) + at[1];
};

/** How long a demo lasts, in seconds: its recording up to the moment its job marked `end`. */
export const demoLength = ({ duration, marks }: Marks) => marks.end ?? duration;

/**
 * One end-to-end clip for the website: the recording filling the frame, the camera closing in on what happens, short
 * captions over it. 1680×1050, as recorded.
 */
export function Demo({ id, recording }: { id: string; recording: Marks }) {
  const frame = useCurrentFrame();
  const script = DEMOS[id];
  const total = Math.round(demoLength(recording) * FPS);
  const t = frame / FPS;
  const at = (a: At) => secondsOf(a, recording.marks);
  // The camera: each shot moves from the one before, eased, over its `move` seconds.
  const shots = script?.camera ?? [wide(0)];
  let camera = { scale: 1, x: 50, y: 50 };
  for (const shot of shots) {
    const from = at(shot.at);
    const move = shot.move ?? 1.1;
    if (t >= from + move) camera = shot;
    else if (t > from) {
      const k = ease(Math.min(1, (t - from) / move));
      camera = {
        scale: camera.scale + (shot.scale - camera.scale) * k,
        x: camera.x + (shot.x - camera.x) * k,
        y: camera.y + (shot.y - camera.y) * k,
      };
      break;
    } else break;
  }
  const fade = interpolate(frame, [0, 10, total - 12, total], [0, 1, 1, 0], clamp);
  return (
    <AbsoluteFill style={{ background: C.plate }}>
      <Fonts />
      <AbsoluteFill style={{ opacity: fade }}>
        <AbsoluteFill style={{ transform: `scale(${camera.scale})`, transformOrigin: `${camera.x}% ${camera.y}%` }}>
          <OffthreadVideo src={staticFile(`clips/${id}.mp4`)} muted style={{ width: '100%', height: '100%' }} />
        </AbsoluteFill>
      </AbsoluteFill>
      {(script?.captions ?? []).map((line) => {
        const from = Math.max(0, Math.round(at(line.from) * FPS));
        const to = Math.min(total, Math.round(at(line.to) * FPS));
        return to > from ? (
          <Sequence key={line.title} from={from} durationInFrames={to - from}>
            <Chip kicker={line.kicker} title={line.title} frames={to - from} />
          </Sequence>
        ) : null;
      })}
    </AbsoluteFill>
  );
}
