// Responsive twins: a main frame and the frames that show its URL at other sizes. They move, copy and go away together.
import { type Change, type Frame, type ImageRef, type Page, PRESETS, type PresetId, type Section } from './types';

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

/** The space between a twin and the frames of its group, and between a section's edge and what it holds. */
const TWIN_GAP = 80;
const SECTION_PAD = 64;

type Box = { x: number; y: number; width: number; height: number };

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * A new twin of the main frame `mainId` at `preset`'s size: right of its group, in its section (which grows to hold it)
 * with its variant, above everything on the page; `installed`, it shows the page as an app. None for a frame that is
 * itself a twin.
 */
export function addTwinChanges(
  page: Page,
  mainId: string,
  preset: PresetId,
  newId: () => string,
  installed = false,
): Change[] {
  const main = page.frames.find((f) => f.id === mainId);
  if (!main || main.twinOf) return [];
  const group = groupOf(page, main.id).flatMap((id) => page.frames.filter((f) => f.id === id));
  const size = PRESETS[preset];
  const frame: Frame = {
    id: newId(),
    name: `${main.name} · ${installed ? 'App' : size.name}`,
    url: main.url,
    x: Math.max(...group.map((f) => f.x + f.width)) + TWIN_GAP,
    y: main.y,
    width: size.width,
    height: size.height,
    z: Math.max(0, ...page.frames.map((f) => f.z), ...page.images.map((i) => i.z)) + 1,
    twinOf: main.id,
  };
  if (installed) frame.installed = true;
  if (main.section !== undefined) frame.section = main.section;
  if (main.variant !== undefined) frame.variant = main.variant;
  const changes: Change[] = [{ op: 'addFrame', page: page.id, frame }];
  const section = page.sections.find((s) => s.id === main.section);
  // What the twin would cover, and all that is right of it there, moves right to leave it its place.
  const right = frame.x - TWIN_GAP;
  const by = frame.width + TWIN_GAP;
  const around = [...page.frames, ...page.images].filter(
    (i) => i.section === main.section && !group.some((g) => g === i),
  );
  const moved = around.some((i) => overlaps(i, frame)) ? around.filter((i) => i.x >= right) : [];
  const move = (item: Frame | ImageRef, dx: number) =>
    changes.push({
      op: page.images.some((i) => i === item) ? 'updateImage' : 'updateFrame',
      id: item.id,
      set: { x: item.x + dx },
    });
  for (const item of moved) move(item, by);
  if (section) {
    const end = Math.max(frame.x + frame.width, ...moved.map((i) => i.x + i.width + by));
    const width = Math.max(section.width, end + SECTION_PAD - section.x);
    const height = Math.max(section.height, frame.y + frame.height + SECTION_PAD - section.y);
    const set: { width?: number; height?: number } = {};
    if (width !== section.width) set.width = width;
    if (height !== section.height) set.height = height;
    if (set.width !== undefined || set.height !== undefined) changes.push({ op: 'updateSection', id: section.id, set });
    const grown = width - section.width;
    const others = page.sections.filter((s) => s !== section);
    if (grown > 0 && others.some((s) => overlaps(s, { ...section, width }) && !overlaps(s, section))) {
      for (const s of others.filter((o) => o.x >= section.x + section.width)) {
        changes.push({ op: 'updateSection', id: s.id, set: { x: s.x + grown } });
        for (const i of [...page.frames, ...page.images]) if (i.section === s.id) move(i, grown);
      }
    }
  }
  return changes;
}
