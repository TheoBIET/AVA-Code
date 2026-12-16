// Captures the user takes from the canvas: of a frame or an element of its page (live, or loaded offscreen for the
// capture), kept as a design capture, copied to the clipboard or exported to Downloads.
import { revealItemInDir } from '@tauri-apps/plugin-opener';

import { api } from '@/lib/api';
import { base64ToBytes, exportName } from '@/lib/design/captures';
import { putMedia } from '@/lib/design/media';
import type { CaptureTarget, ElementFacts } from '@/lib/design/protocol';
import type { Frame, ServerStatus } from '@/lib/design/types';
import { notify } from '@/lib/notify';
import { FILE_MANAGER } from '@/lib/platform';

import { queueCapture } from './FrameCaptureHost';

/** Where a capture is taken: a frame of the canvas of `root`, whose page `server` serves. */
export type ShotFrame = { root: string; frame: Frame; server: ServerStatus | null };

type Shot = { png: string };

/**
 * A PNG of `target` in the frame at `ratio`: in its page live on the canvas, waiting for one still loading there, else
 * in its page loaded offscreen for the capture (`serveCapture`), after the captures already asked for, agents' too.
 */
export async function shoot({ root, frame, server }: ShotFrame, target: CaptureTarget, ratio: number): Promise<Shot> {
  const outcome = await queueCapture({
    requestId: crypto.randomUUID(),
    root,
    frameId: frame.id,
    path: target.kind === 'element' ? target.path : null,
    ratio,
    frame: { url: frame.url, width: frame.width, height: frame.height, installed: frame.installed === true },
    server,
  });
  if ('error' in outcome) throw new Error(outcome.error);
  return outcome;
}

const pngBlob = (shot: Shot) => new Blob([base64ToBytes(shot.png).slice().buffer], { type: 'image/png' });

/** Captures `target` at 2× and keeps it below the root (`.ava/design/captures/`); its path there. */
export async function keepCapture(
  projectId: string,
  at: ShotFrame | null,
  target: CaptureTarget,
  name: string,
): Promise<string> {
  if (!at) throw new Error('That frame is no longer on the page.');
  const shot = await shoot(at, target, 2);
  // Into the copy it was taken of: refused when the view moved to another session meanwhile.
  const file = await api.designMediaSave(projectId, 'capture', base64ToBytes(shot.png), {
    frame: at.frame.id,
    name,
    root: at.root,
  });
  putMedia(projectId, at.root, file, `data:image/png;base64,${shot.png}`);
  return file;
}

/** Copies a 2× PNG of `target` to the clipboard (the capture is handed over as it is taken, so the click still counts). */
export async function copyPng(at: ShotFrame, target: CaptureTarget, what: string) {
  try {
    const blob = shoot(at, target, 2).then(pngBlob);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    notify.success(`Copied a PNG of ${what}`);
  } catch (e) {
    notify.error('Couldn’t capture it', e);
  }
}

/** Exports a PNG of the frame, or of the element `facts` describes, at 1× or 2× into Downloads, and says where. */
export async function exportPng(at: ShotFrame, facts: ElementFacts | null, ratio: 1 | 2) {
  const name = exportName(at.frame, facts, ratio);
  try {
    const target: CaptureTarget = facts ? { kind: 'element', path: facts.path } : { kind: 'frame' };
    const shot = await shoot(at, target, ratio);
    const path = await api.designExportPng(base64ToBytes(shot.png), name);
    notify.success(`Saved ${name} to Downloads`, undefined, {
      action: {
        label: `Show in ${FILE_MANAGER}`,
        onClick: () => void revealItemInDir(path).catch((e: unknown) => notify.error('Couldn’t show it', e)),
      },
    });
  } catch (e) {
    notify.error(`Couldn’t export ${name}`, e);
  }
}
