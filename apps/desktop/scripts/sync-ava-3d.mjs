// Copies AVA's 3D kit into the app: `node apps/desktop/scripts/sync-ava-3d.mjs <kit folder>`.
//
// The kit (made outside the repo) has `manifest.json` and one 1024 px PNG per part, all aligned on the same canvas.
// Each part the manifest names, its colour variants included, becomes a WebP in `src/assets/ava-icon-3d/` (a tenth of
// the size, the alpha kept lossless), and the manifest is copied with the files renamed. Presets and sheets stay out:
// the app draws presets from their parts. Run it again whenever the kit changes; the old copy is replaced.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const kit = process.argv[2];
if (!kit) {
  console.error('Usage: node apps/desktop/scripts/sync-ava-3d.mjs <kit folder>');
  process.exit(1);
}
const source = resolve(kit);
const out = join(dirname(fileURLToPath(import.meta.url)), '../src/assets/ava-icon-3d');
const manifest = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8'));

rmSync(out, { recursive: true, force: true });
let bytes = 0;
let count = 0;

/** A part's PNG as WebP beside the others; its new name, relative to the kit, or null when the PNG is missing. */
function copy(file) {
  if (typeof file !== 'string' || !file.endsWith('.png')) return file;
  if (!existsSync(join(source, file))) {
    // The kit may still be in the making: a part without its picture is left out.
    console.warn(`missing ${file}: left out`);
    return null;
  }
  const renamed = file.replace(/\.png$/, '.webp');
  const target = join(out, renamed);
  mkdirSync(dirname(target), { recursive: true });
  const result = spawnSync(
    'cwebp',
    ['-quiet', '-q', '86', '-alpha_q', '100', '-m', '6', join(source, file), '-o', target],
    {
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  );
  if (result.status !== 0) throw new Error(`cwebp failed on ${file} (brew install webp)`);
  bytes += statSync(target).size;
  count += 1;
  return renamed;
}

/** Every `file` in a part and in its variants (when they are objects of their own); null without its picture. */
function copyPart(part) {
  const file = copy(part.file);
  if (!file) return null;
  const copied = { ...part, file };
  if (Array.isArray(part.variants)) {
    copied.variants = part.variants
      .map((v) => (v && typeof v === 'object' && 'file' in v ? { ...v, file: copy(v.file) } : v))
      .filter((v) => !(v && typeof v === 'object' && 'file' in v && !v.file));
  }
  return copied;
}

const parts = manifest.parts.map(copyPart).filter(Boolean);
const presets = manifest.presets.map(({ png: _png, ...preset }) => preset);
mkdirSync(out, { recursive: true });
const written = join(out, 'manifest.json');
writeFileSync(written, `${JSON.stringify({ ...manifest, parts, presets }, null, 2)}\n`);
// In the repository's format, so `pnpm format:check` passes.
spawnSync('pnpm', ['exec', 'oxfmt', written], { cwd: join(out, '../../..'), stdio: 'inherit' });
console.log(`${count} parts, ${(bytes / 1024 / 1024).toFixed(1)} MB, in ${out}`);
