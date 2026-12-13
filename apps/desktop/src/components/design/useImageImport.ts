import { useCallback, useMemo } from 'react';

import { api } from '@/lib/api';
import type { RunEdit } from '@/lib/design/editQueue';
import type { Point } from '@/lib/design/geometry';
import { IMAGE_MAX_BYTES, imageName, isImageFile, type Placed, placeImages } from '@/lib/design/images';
import { putMedia } from '@/lib/design/media';
import { notify } from '@/lib/notify';

/** An image's own size, read from its URL; 0 × 0 when the browser cannot tell (an SVG without a size). */
function naturalSize(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = url;
  });
}

function dataUrlOf(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Unreadable'));
    reader.onerror = () => reject(reader.error ?? new Error('Unreadable'));
    reader.readAsDataURL(file);
  });
}

/** Tells what could not be kept, once for the lot. */
function tellFailures(failures: unknown[]) {
  const [first] = failures;
  if (first === undefined) return;
  notify.error(failures.length === 1 ? 'Couldn’t add the image' : `Couldn’t add ${failures.length} images`, first);
}

/**
 * Image references onto the canvas: files dropped or pasted, or one picked with the I tool. Each is kept by the
 * backend (`design_media_save` kind `asset`, `design_asset_from_path`) before it is placed, so the canvas only names
 * files in `.ava/design/assets/`; the canvas shows it at once from what it read. `place` puts them at a world point
 * as one batch (one undo step) and selects them.
 */
export function useImageImport({
  projectId,
  root,
  run,
  select,
  newId,
}: {
  projectId: string;
  root: string;
  run: RunEdit;
  select: (ids: string[]) => void;
  newId: () => string;
}) {
  /** Files from Finder or the clipboard, kept as assets; what is not an image, or too big, is said and left out. */
  const fromFiles = useCallback(
    async (files: File[], pasted: boolean): Promise<Placed[]> => {
      const images = files.filter(isImageFile);
      if (images.length === 0) {
        if (files.length > 0) notify.error('Only images go on the canvas', 'PNG, JPEG, GIF, WebP or SVG files.');
        return [];
      }
      const skipped = files.filter((f) => !isImageFile(f));
      if (skipped.length > 0) {
        const first = skipped[0]?.name ?? '';
        notify.info(
          skipped.length === 1 ? `Skipped ${first || 'a file'}` : `Skipped ${skipped.length} files`,
          'Only images go on the canvas: PNG, JPEG, GIF, WebP or SVG.',
        );
      }
      const results = await Promise.allSettled(
        images.map(async (file): Promise<Placed> => {
          if (file.size > IMAGE_MAX_BYTES) throw new Error(`${file.name || 'The image'} is over 20 MB.`);
          const saved = await api.designMediaSave(projectId, 'asset', new Uint8Array(await file.arrayBuffer()), {
            name: file.name,
            root,
          });
          const url = await dataUrlOf(file);
          putMedia(projectId, root, saved, url);
          return { file: saved, name: imageName(file.name, pasted), ...(await naturalSize(url)) };
        }),
      );
      tellFailures(results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : [])));
      return results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    },
    [projectId, root],
  );

  /** A file of the Mac (the I tool's pick), kept as an asset. */
  const fromPath = useCallback(
    async (path: string): Promise<Placed | null> => {
      try {
        const saved = await api.designAssetFromPath(projectId, path);
        const url = await api.designMediaUrl(projectId, saved);
        putMedia(projectId, root, saved, url);
        return { file: saved, name: imageName(path), ...(await naturalSize(url)) };
      } catch (e) {
        tellFailures([e]);
        return null;
      }
    },
    [projectId, root],
  );

  /** Puts kept images on the page shown, centred on `at` (world coordinates), and selects them. */
  const place = useCallback(
    async (placed: Placed[], at: Point) => {
      if (placed.length === 0) return;
      let ids: string[] = [];
      const label = placed.length === 1 ? `Add ${placed[0]?.name ?? 'an image'}` : `Add ${placed.length} images`;
      const done = await run(label, (page) => {
        const out = placeImages(page, placed, at, newId);
        ids = out.ids;
        return out.changes;
      });
      if (done) select(ids);
    },
    [run, select, newId],
  );

  return useMemo(() => ({ fromFiles, fromPath, place }), [fromFiles, fromPath, place]);
}
