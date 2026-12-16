// Picks: the one frame chosen per section, starred. A twin stands for its main (they show the same page).
import type { Change, Page } from './types';

/** What the star of `frameId` picks: its main frame in its section, or null when the frame is in no section. */
export function pickTarget(
  page: Page,
  frameId: string,
): { frame: string; section: string; sectionName: string } | null {
  const frame = page.frames.find((f) => f.id === frameId);
  if (!frame) return null;
  const main = (frame.twinOf && page.frames.find((f) => f.id === frame.twinOf)) || frame;
  const section = main.section ? page.sections.find((s) => s.id === main.section) : undefined;
  return section ? { frame: main.id, section: section.id, sectionName: section.name } : null;
}

/** The star clicked: picks the frame for its section, or takes the pick back when it was already the one. */
export function pickChange(page: Page, picks: Record<string, string>, frameId: string): Change | null {
  const target = pickTarget(page, frameId);
  if (!target) return null;
  const picked = picks[target.section] === target.frame;
  return { op: 'setPick', section: target.section, frame: picked ? null : target.frame };
}
