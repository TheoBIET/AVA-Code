/*
 * Renders the Remotion compositions and turns them, with the screenshots, into what the README and the website use,
 * in docs/media:
 *
 *   tour.mp4, clip-agent.mp4  the website's videos: the screen alone, 1440×900, H.264
 *   tour.webp, clip-*.webp    animated WebP for the README (GitHub plays them inline)
 *   <shot>.webp               every screenshot of public/shots, as WebP
 *   card.png                  the social card (og:image), 1200×630
 *
 *   pnpm --filter @ava/showcase render             everything
 *   pnpm --filter @ava/showcase render terminal    only these compositions (stills are always redone)
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
const media = join(here, '../../docs/media');
mkdirSync(out, { recursive: true });
mkdirSync(media, { recursive: true });

const only = process.argv.slice(2);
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
  console.log(`${file.padEnd(18)} ${(statSync(join(media, file)).size / 1024).toFixed(0).padStart(6)} KB`);
}
