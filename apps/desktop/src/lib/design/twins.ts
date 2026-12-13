// Responsive twins: a main frame and the frames that show its URL at other sizes. They move, copy and go away together.
import type { Change, Frame, ImageRef, Page, Section } from './types';

/** The frame `id`'s group: its main first, then the main's twins. Anything that is not a frame is its own group. */
export function groupOf(page: Page, id: string): string[] {
  const frame = page.frames.find((f) => f.id === id);
  if (!frame) return [id];
  const main = (frame.twinOf && page.frames.find((f) => f.id === frame.twinOf)) || frame;
  return [main.id, ...page.frames.filter((f) => f.twinOf === main.id).map((f) => f.id)];
}

/** `ids` with each frame's whole group, in order, each once. */
export function withTwins(page: Page, ids: string[]): string[] {
  return [...new Set(ids.flatMap((id) => groupOf(page, id)))];
}

/**
 * The changes that copy `ids` (sections bring their frames and images), moved by `offset`, above everything on the
 * page. A twin copied with its main points at the copy of its main; a twin copied alone becomes a main. Comments and
 * picks stay with the originals. `copies`, when given, is filled with each copied item's id to its copy's.
 */
export function cloneItems(
  page: Page,
  ids: string[],
  offset: { x: number; y: number },
  newId: () => string,
  copies?: Map<string, string>,
): Change[] {
  const wanted = new Set(ids);
  const sections = page.sections.filter((s) => wanted.has(s.id));
  const inCopied = (item: { id: string; section?: string }) =>
    wanted.has(item.id) || (item.section !== undefined && sections.some((s) => s.id === item.section));
  const frames = page.frames.filter(inCopied);
  const images = page.images.filter(inCopied);

  const ids2 = copies ?? new Map<string, string>();
  const idOf = (id: string) => {
    let next = ids2.get(id);
    if (next === undefined) {
      next = newId();
      ids2.set(id, next);
    }
    return next;
  };
  for (const item of [...sections, ...frames, ...images]) idOf(item.id);

  // Above the page's top, in the originals' stacking order.
  let z = Math.max(0, ...page.frames.map((f) => f.z), ...page.images.map((i) => i.z));
  const zOf = new Map<string, number>();
  for (const item of [...frames, ...images].sort((a, b) => a.z - b.z)) zOf.set(item.id, ++z);

  const moved = <T extends { x: number; y: number; section?: string }>(item: T): T => {
    const out = { ...item, x: item.x + offset.x, y: item.y + offset.y };
    if (item.section !== undefined) out.section = ids2.get(item.section) ?? item.section;
    return out;
  };
  const section = (s: Section): Change => ({
    op: 'addSection',
    page: page.id,
    section: { ...moved(s), id: idOf(s.id) },
  });
  const frame = (f: Frame): Change => {
    const { twinOf, ...rest } = moved(f);
    const copy: Frame = { ...rest, id: idOf(f.id), z: zOf.get(f.id) ?? f.z };
    const main = twinOf === undefined ? undefined : ids2.get(twinOf);
    if (main !== undefined) copy.twinOf = main;
    return { op: 'addFrame', page: page.id, frame: copy };
  };
  const image = (i: ImageRef): Change => ({
    op: 'addImage',
    page: page.id,
    image: { ...moved(i), id: idOf(i.id), z: zOf.get(i.id) ?? i.z },
  });
  // Mains before twins, so a batch reads in order.
  const mains = frames.filter((f) => f.twinOf === undefined || !ids2.has(f.twinOf));
  const twins = frames.filter((f) => !mains.includes(f));
  return [...sections.map(section), ...mains.map(frame), ...twins.map(frame), ...images.map(image)];
}
