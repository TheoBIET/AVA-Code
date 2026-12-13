// Captures the user takes from the canvas: of a live frame or an element of its page, kept as a design capture, copied
// to the clipboard or exported to Downloads.
import { revealItemInDir } from '@tauri-apps/plugin-opener';

import { api } from '@/lib/api';
import { base64ToBytes, type Captured, captureFrame, exportName } from '@/lib/design/captures';
import { putMedia } from '@/lib/design/media';
import type { CaptureTarget, ElementFacts } from '@/lib/design/protocol';
import type { Frame } from '@/lib/design/types';
import { notify } from '@/lib/notify';
import { FILE_MANAGER } from '@/lib/platform';

import { liveFrame } from './useFrameBridge';

const NOT_LIVE = 'The frame’s page isn’t live yet: bring it into view and wait for it to load.';

/** A PNG of `target` in the live frame `frameId` of `root`, at `ratio`. */
export function shoot(root: string, frameId: string, target: CaptureTarget, ratio: number): Promise<Captured> {
  const bridge = liveFrame(root, frameId);
  if (!bridge) return Promise.reject(new Error(NOT_LIVE));
  return captureFrame(bridge, target, ratio);
}

const pngBlob = (shot: Captured) => new Blob([base64ToBytes(shot.png).slice().buffer], { type: 'image/png' });

/** Captures `target` at 2× and keeps it below the root (`.ava/design/captures/`); its path there. */
export async function keepCapture(
  projectId: string,
  root: string,
  frameId: string,
  target: CaptureTarget,
  name: string,
): Promise<string> {
  const shot = await shoot(root, frameId, target, 2);
  const file = await api.designMediaSave(projectId, 'capture', base64ToBytes(shot.png), { frame: frameId, name });
  putMedia(projectId, root, file, `data:image/png;base64,${shot.png}`);
  return file;
}

/** Copies a 2× PNG of `target` to the clipboard (the capture is handed over as it is taken, so the click still counts). */
export async function copyPng(root: string, frame: Frame, target: CaptureTarget, what: string) {
  try {
    const blob = shoot(root, frame.id, target, 2).then(pngBlob);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    notify.success(`Copied a PNG of ${what}`);
  } catch (e) {
    notify.error('Couldn’t capture it', e);
  }
}

/** Exports a PNG of the frame, or of the element `facts` describes, at 1× or 2× into Downloads, and says where. */
export async function exportPng(root: string, frame: Frame, facts: ElementFacts | null, ratio: 1 | 2) {
  const name = exportName(frame, facts, ratio);
  try {
    const target: CaptureTarget = facts ? { kind: 'element', path: facts.path } : { kind: 'frame' };
    const shot = await shoot(root, frame.id, target, ratio);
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
