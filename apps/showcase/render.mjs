/*
 * Renders the Remotion compositions and turns them, with the screenshots, into what the README and the website use,
 * in docs/media:
 *
 *   tour.mp4, clip-agent.mp4  the website's videos: the screen alone, 1440×900, H.264
 *   tour.webp, clip-*.webp    animated WebP for the README (GitHub plays them inline)
 *   <shot>.webp               every screenshot of public/shots, as WebP
 *   card.png                  the social card (og:image), 1200×630
 *   demo-*.mp4, .webm, .webp  the website's end-to-end clips (16:10, 1680×1050): H.264 and VP9, and a still poster
 *
 *   pnpm --filter @ava/showcase render             everything
 *   pnpm --filter @ava/showcase render terminal    only these compositions (stills are always redone)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
const media = join(here, '../../docs/media');
mkdirSync(out, { recursive: true });
mkdirSync(media, { recursive: true });

const only = process.argv.slice(2);

/** The moment of each demo its poster shows: seconds, a mark of its recording, or a mark and seconds after it. */
const DEMO_POSTERS = {
  'demo-board-to-agents': ['back', 2.6],
  'demo-orchestrator': ['board', 6],
  'demo-hermes': ['answer', 5],
  'demo-code-ctrlk': ['ctrlk', 4],
  'demo-memory-skills': ['graph', 3],
  'demo-built-with-ava': ['notes', 6],
};
const wanted = (name) => only.length === 0 || only.includes(name);

function run(command, args) {
  const result = spawnSync(command, args, { cwd: here, stdio: ['ignore', 'ignore', 'inherit'] });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed`);
}

const remotion = (...args) => run('pnpm', ['exec', 'remotion', ...args]);
const ffmpeg = (...args) => run('ffmpeg', ['-y', '-loglevel', 'error', ...args]);

/**
 * An animated WebP the README can show inline: `width` wide, `fps` frames a second. ffmpeg cuts the frames (Homebrew's
 * build has no WebP encoder), img2webp from libwebp assembles them.
 */
function webp(video, name, { width = 1280, fps = 20, quality = 72 } = {}) {
  const frames = join(out, `${name}.frames`);
  rmSync(frames, { recursive: true, force: true });
  mkdirSync(frames);
  ffmpeg('-i', video, '-vf', `fps=${fps},scale=${width}:-1:flags=lanczos`, join(frames, '%05d.png'));
  const files = readdirSync(frames)
    .sort()
    .map((f) => join(frames, f));
  run('img2webp', [
    '-loop',
    '0',
    '-lossy',
    '-q',
    String(quality),
    '-m',
    '4',
    '-d',
    String(Math.round(1000 / fps)),
    ...files,
    '-o',
    join(media, `${name}.webp`),
  ]);
  rmSync(frames, { recursive: true, force: true });
}

/** Each composition and the animated WebP it becomes (`clip-…`: the stills keep the plain names). */
const clips = [
  { id: 'tour', name: 'tour', webp: { width: 1000, fps: 12, quality: 58 } },
  { id: 'terminal', name: 'clip-agent', webp: { width: 1100, fps: 15, quality: 62 } },
  { id: 'palette', name: 'clip-palette', webp: { width: 1100, fps: 20, quality: 66 } },
  // The website's videos: the screen alone, the page draws the window.
  { id: 'screen-tour', mp4: 'tour.mp4' },
  { id: 'screen-agent', mp4: 'clip-agent.mp4' },
];

for (const clip of clips) {
  if (!wanted(clip.id)) continue;
  const video = join(out, `${clip.id}.mp4`);
  remotion('render', 'src/index.ts', clip.id, video, '--codec=h264', '--crf=16');
  if (clip.webp) webp(video, clip.name, clip.webp);
  if (clip.mp4) {
    ffmpeg(
      '-i',
      video,
      '-c:v',
      'libx264',
      '-crf',
      '23',
      '-preset',
      'slow',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      '-an',
      join(media, clip.mp4),
    );
  }
  console.log(`rendered ${clip.id}`);
}

/**
 * The end-to-end clips, from capture.mjs's `demo-*` recordings: H.264 for every browser, VP9 a little lighter, and the
 * poster the page shows before it plays, a still at the moment the composition names.
 */
const demos = [
  'demo-board-to-agents',
  'demo-orchestrator',
  'demo-hermes',
  'demo-code-ctrlk',
  'demo-memory-skills',
  'demo-built-with-ava',
];

for (const id of demos) {
  if (!wanted(id) || !existsSync(join(here, 'public/clips', `${id}.mp4`))) continue;
  const video = join(out, `${id}.mp4`);
  remotion('render', 'src/index.ts', id, video, '--codec=h264', '--crf=14');
  ffmpeg(
    '-i',
    video,
    '-c:v',
    'libx264',
    '-crf',
    '24',
    '-preset',
    'slow',
    '-tune',
    'animation',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-an',
    join(media, `${id}.mp4`),
  );
  ffmpeg(
    '-i',
    video,
    '-c:v',
    'libvpx-vp9',
    '-crf',
    '36',
    '-b:v',
    '0',
    '-row-mt',
    '1',
    '-deadline',
    'good',
    '-cpu-used',
    '2',
    '-pix_fmt',
    'yuv420p',
    '-an',
    join(media, `${id}.webm`),
  );
  const poster = join(out, `${id}.png`);
  remotion('still', 'src/index.ts', id, poster, `--frame=${posterFrame(id)}`);
  run('cwebp', ['-quiet', '-q', '84', '-m', '6', poster, '-o', join(media, `${id}.webp`)]);
  console.log(`rendered ${id}`);
}

/** The frame of a demo its poster shows: its `DEMO_POSTERS` moment, from the recording's marks. */
function posterFrame(id) {
  const { marks } = JSON.parse(readFileSync(join(here, 'public/clips', `${id}.json`), 'utf8'));
  const at = DEMO_POSTERS[id];
  let seconds = at;
  if (typeof at === 'string') seconds = marks[at];
  else if (Array.isArray(at)) seconds = marks[at[0]] + at[1];
  return Math.max(0, Math.round(seconds * 30));
}

if (wanted('card')) {
  remotion('still', 'src/index.ts', 'card', join(media, 'card.png'));
  console.log('rendered card');
}

for (const file of readdirSync(join(here, 'public/shots'))) {
  if (!file.endsWith('.png')) continue;
  const name = file.replace(/\.png$/, '');
  run('cwebp', ['-quiet', '-q', '86', '-m', '6', join(here, 'public/shots', file), '-o', join(media, `${name}.webp`)]);
}

for (const file of readdirSync(media).sort()) {
  console.log(`${file.padEnd(28)} ${(statSync(join(media, file)).size / 1024).toFixed(0).padStart(6)} KB`);
}
