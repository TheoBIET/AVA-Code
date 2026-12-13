// The design canvas and server of `pnpm dev:web`, in memory: the same rules as Rust's (`design/{canvas,edit,layout,
// open}.rs`) so the UI meets the same refusals, a history of snapshots for undo and redo, and a fake design server
// whose frames are the static Halden Store pages (`public/design-demo/halden-store/`).
import { DEMO_PROXY } from './frameUrl';
import type {
  CanvasState,
  CaptureRequest,
  Change,
  Frame,
  HistoryItem,
  NewFrame,
  Page,
  Canvas,
  PresetId,
  ServerRun,
  ServerStatus,
} from './types';
import { DEFAULT_PRESET, PRESETS } from './types';

const CANVAS_FILE = '.ava/design/canvas.json';
const CAPTURES_DIR = '.ava/design/captures';
const ASSETS_DIR = '.ava/design/assets';
const MAX_FRAMES = 400;
const MAX_NAME = 120;
const MAX_VARIANT = 24;
const MAX_BODY = 10_000;
const MAX_URL = 2048;
const HISTORY_CAP = 200;
// Where new frames go (layout.rs).
const GAP = 80;
const GROUP_GAP = 120;
const SECTION_PAD = 64;

// ---- Validation (canvas.rs)

const chars = (s: string) => [...s].length;

function sizeOk(kind: string, id: string, w: number, h: number, min: number, max: number): string | null {
  const good = (v: number) => Number.isFinite(v) && v > 0 && v >= min && v <= max;
  if (good(w) && good(h)) return null;
  return min > 0
    ? `${kind} "${id}": width and height must be between ${min} and ${max}`
    : `${kind} "${id}": width and height must be above 0 and at most ${max}`;
}

function urlOk(url: string): boolean {
  // oxlint-disable-next-line no-control-regex -- control characters are what is refused.
  return url.startsWith('/') && !url.startsWith('//') && url.length <= MAX_URL && !/[\s\u0000-\u001f\u007f]/.test(url);
}

function fileIn(dir: string, file: string, exts: string[]): boolean {
  if (!file.startsWith(`${dir}/`)) return false;
  const rest = file.slice(dir.length + 1);
  const dot = rest.lastIndexOf('.');
  if (dot < 0) return false;
  const stem = rest.slice(0, dot);
  return /^[A-Za-z0-9_-]+$/.test(stem) && exts.includes(rest.slice(dot + 1));
}

const captureOk = (file: string) => fileIn(CAPTURES_DIR, file, ['png']);
const assetOk = (file: string) => fileIn(ASSETS_DIR, file, ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']);

function findFrame(c: Canvas, id: string): Frame | undefined {
  for (const p of c.pages) {
    const f = p.frames.find((x) => x.id === id);
    if (f) return f;
  }
  return undefined;
}

/** Why the canvas is not acceptable, as Rust says it; null when it is. */
export function validateCanvas(c: Canvas): string | null {
  if (c.pages.length === 0) return 'the canvas needs at least one page';
  const seen = new Set<string>();
  const claim = (kind: string, id: string): string | null => {
    if (id === '') return `a ${kind} has no id`;
    if (seen.has(id)) return `id "${id}" is used twice (${kind})`;
    seen.add(id);
    return null;
  };
  const name = (kind: string, id: string, n: string) =>
    chars(n) > MAX_NAME ? `${kind} "${id}": name is longer than ${MAX_NAME}` : null;
  let frames = 0;
  for (const page of c.pages) {
    const e = claim('page', page.id) ?? name('page', page.id, page.name);
    if (e) return e;
    for (const s of page.sections) {
      const e2 =
        claim('section', s.id) ?? name('section', s.id, s.name) ?? sizeOk('section', s.id, s.width, s.height, 0, 20000);
      if (e2) return e2;
    }
    for (const f of page.frames) {
      frames += 1;
      const e3 =
        claim('frame', f.id) ?? name('frame', f.id, f.name) ?? sizeOk('frame', f.id, f.width, f.height, 200, 4096);
      if (e3) return e3;
      if (!urlOk(f.url)) {
        return `frame "${f.id}": url must be a path starting with a single / (no spaces, at most ${MAX_URL} bytes)`;
      }
      if (f.variant !== undefined && chars(f.variant) > MAX_VARIANT) {
        return `frame "${f.id}": variant is longer than ${MAX_VARIANT}`;
      }
      if (f.section !== undefined && !page.sections.some((s) => s.id === f.section)) {
        return `frame "${f.id}": section "${f.section}" is not on its page`;
      }
      if (f.twinOf !== undefined) {
        const main = page.frames.find((m) => m.id === f.twinOf);
        if (!main) return `frame "${f.id}": twin of "${f.twinOf}", which is not on its page`;
        if (main.twinOf !== undefined) return `frame "${f.id}": a twin cannot be the main of a twin`;
        if (main.url !== f.url) return `frame "${f.id}": a twin has the url of its main`;
      }
    }
    for (const i of page.images) {
      const e4 =
        claim('image', i.id) ?? name('image', i.id, i.name) ?? sizeOk('image', i.id, i.width, i.height, 0, 20000);
      if (e4) return e4;
      if (!assetOk(i.file)) return `image "${i.id}": file must be in ${ASSETS_DIR} as png, jpg, gif, webp or svg`;
      if (i.section !== undefined && !page.sections.some((s) => s.id === i.section)) {
        return `image "${i.id}": section "${i.section}" is not on its page`;
      }
    }
  }
  if (frames > MAX_FRAMES) return `the canvas holds at most ${MAX_FRAMES} frames`;
  for (const [section, frame] of Object.entries(c.picks)) {
    if (!c.pages.some((p) => p.sections.some((s) => s.id === section))) return `pick: no section "${section}"`;
    if (findFrame(c, frame)?.section !== section) return `pick: frame "${frame}" is not in section "${section}"`;
  }
  for (const k of c.comments) {
    const e5 = claim('comment', k.id);
    if (e5) return e5;
    if (!findFrame(c, k.frame)) return `comment "${k.id}": no frame "${k.frame}"`;
    if (k.capture !== undefined && !captureOk(k.capture)) {
      return `comment "${k.id}": capture must be a png in ${CAPTURES_DIR}`;
    }
    if (k.body.length > MAX_BODY) return `comment "${k.id}": body is longer than ${MAX_BODY}`;
    for (const r of k.replies) {
      const e6 = claim('reply', r.id);
      if (e6) return e6;
      if (r.body.length > MAX_BODY) return `reply "${r.id}": body is longer than ${MAX_BODY}`;
    }
  }
  for (const p of c.proofs) {
    const e7 = claim('proof', p.id);
    if (e7) return e7;
    if (!findFrame(c, p.frame)) return `proof "${p.id}": no frame "${p.frame}"`;
    if (!captureOk(p.before) || (p.after !== undefined && !captureOk(p.after))) {
      return `proof "${p.id}": capture must be a png in ${CAPTURES_DIR}`;
    }
  }
  return null;
}

// ---- Edits (edit.rs)

/** Sets the fields `patch` gives; a `null` clears an optional one. */
function patch<T extends object>(target: T, set: object) {
  for (const [key, value] of Object.entries(set)) {
    if (value === undefined) continue;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the patch's keys are the target's.
    const t = target as Record<string, unknown>;
    if (value === null) delete t[key];
    else t[key] = value;
  }
}

function dropFrames(c: Canvas, ids: Set<string>) {
  for (const p of c.pages) p.frames = p.frames.filter((f) => !ids.has(f.id));
  for (const [s, f] of Object.entries(c.picks)) if (ids.has(f)) delete c.picks[s];
  c.comments = c.comments.filter((x) => !ids.has(x.frame));
  c.proofs = c.proofs.filter((x) => !ids.has(x.frame));
}

function pageOf(c: Canvas, id: string): Page {
  const page = c.pages.find((p) => p.id === id);
  if (!page) throw new Error(`no page "${id}"`);
  return page;
}

function applyOne(c: Canvas, change: Change) {
  switch (change.op) {
    case 'addPage':
      c.pages.push(structuredClone(change.page));
      return;
    case 'updatePage':
      pageOf(c, change.id).name = change.name;
      return;
    case 'removePage': {
      if (c.pages.length === 1) throw new Error('the last page cannot be removed');
      const page = pageOf(c, change.id);
      dropFrames(c, new Set(page.frames.map((f) => f.id)));
      for (const s of page.sections) delete c.picks[s.id];
      c.pages = c.pages.filter((p) => p.id !== change.id);
      return;
    }
    case 'addSection':
      pageOf(c, change.page).sections.push(structuredClone(change.section));
      return;
    case 'updateSection': {
      const s = c.pages.flatMap((p) => p.sections).find((x) => x.id === change.id);
      if (!s) throw new Error(`no section "${change.id}"`);
      patch(s, change.set);
      return;
    }
    case 'removeSection': {
      const page = c.pages.find((p) => p.sections.some((s) => s.id === change.id));
      if (!page) throw new Error(`no section "${change.id}"`);
      page.sections = page.sections.filter((s) => s.id !== change.id);
      for (const item of [...page.frames, ...page.images]) if (item.section === change.id) delete item.section;
      delete c.picks[change.id];
      return;
    }
    case 'addFrame':
      pageOf(c, change.page).frames.push(structuredClone(change.frame));
      return;
    case 'updateFrame': {
      const f = findFrame(c, change.id);
      if (!f) throw new Error(`no frame "${change.id}"`);
      patch(f, change.set);
      const url = change.set.url;
      if (f.twinOf === undefined && url !== undefined) {
        for (const t of c.pages.flatMap((p) => p.frames)) if (t.twinOf === change.id) t.url = url;
      }
      return;
    }
    case 'removeFrame': {
      if (!findFrame(c, change.id)) throw new Error(`no frame "${change.id}"`);
      const gone = new Set([change.id]);
      for (const t of c.pages.flatMap((p) => p.frames)) if (t.twinOf === change.id) gone.add(t.id);
      dropFrames(c, gone);
      return;
    }
    case 'addImage':
      pageOf(c, change.page).images.push(structuredClone(change.image));
      return;
    case 'updateImage': {
      const i = c.pages.flatMap((p) => p.images).find((x) => x.id === change.id);
      if (!i) throw new Error(`no image "${change.id}"`);
      patch(i, change.set);
      return;
    }
    case 'removeImage': {
      const page = c.pages.find((p) => p.images.some((i) => i.id === change.id));
      if (!page) throw new Error(`no image "${change.id}"`);
      page.images = page.images.filter((i) => i.id !== change.id);
      return;
    }
    case 'setPick':
      if (change.frame === null) delete c.picks[change.section];
      else c.picks[change.section] = change.frame;
      return;
    case 'addComment':
      c.comments.push(structuredClone(change.comment));
      return;
    case 'replyComment':
      commentOf(c, change.id).replies.push(structuredClone(change.reply));
      return;
    case 'resolveComment': {
      const k = commentOf(c, change.id);
      if (change.resolved) k.resolved = true;
      else delete k.resolved;
      return;
    }
    case 'removeComment':
      commentOf(c, change.id);
      c.comments = c.comments.filter((k) => k.id !== change.id);
      return;
    case 'addProof':
      c.proofs.push(structuredClone(change.proof));
      return;
    case 'updateProof': {
      const p = c.proofs.find((x) => x.id === change.id);
      if (!p) throw new Error(`no proof "${change.id}"`);
      if (change.after !== null) p.after = change.after;
      if (change.task !== null) p.task = change.task;
      return;
    }
    case 'setBackground':
      c.background = change.background;
      return;
  }
}

function commentOf(c: Canvas, id: string) {
  const k = c.comments.find((x) => x.id === id);
  if (!k) throw new Error(`no comment "${id}"`);
  return k;
}

/** The canvas after a batch, all-or-nothing; throws Rust's refusal. */
export function applyChanges(canvas: Canvas, changes: Change[]): Canvas {
  const next = structuredClone(canvas);
  for (const change of changes) applyOne(next, change);
  const error = validateCanvas(next);
  if (error) throw new Error(error);
  return next;
}

/** The ids a batch touched, for the activity marks. */
export function touchedBy(changes: Change[]): string[] {
  return changes.flatMap((c): string[] => {
    switch (c.op) {
      case 'addPage':
        return [c.page.id];
      case 'addSection':
        return [c.section.id];
      case 'addFrame':
        return [c.frame.id];
      case 'addImage':
        return [c.image.id];
      case 'addComment':
        return [c.comment.id];
      case 'addProof':
        return [c.proof.id];
      case 'setPick':
        return [c.section];
      case 'updatePage':
      case 'updateSection':
      case 'updateFrame':
      case 'updateImage':
      case 'replyComment':
      case 'resolveComment':
      case 'updateProof':
        return [c.id];
      default:
        return [];
    }
  });
}

/** The ids whose item differs between two canvases (an undo's or a redo's marks). */
function changedIds(before: Canvas, after: Canvas): string[] {
  const items = (c: Canvas) =>
    new Map<string, string>(
      [...c.pages.flatMap((p) => [p, ...p.sections, ...p.frames, ...p.images]), ...c.comments, ...c.proofs].map(
        (item) => [item.id, JSON.stringify(item)],
      ),
    );
  const a = items(before);
  const b = items(after);
  return [...b].filter(([id, json]) => a.get(id) !== json).map(([id]) => id);
}

// ---- New frames (layout.rs)

/** The changes that add a frame (and its twin) and the new frames' ids, main first. */
export function frameChanges(
  canvas: Canvas,
  spec: NewFrame,
  newId: () => string,
): { changes: Change[]; ids: string[] } {
  const page = spec.page ? canvas.pages.find((p) => p.id === spec.page) : canvas.pages[0];
  if (!page) throw new Error(spec.page ? `no page "${spec.page}"` : 'the canvas has no page');
  const presetOf = (id: string) => {
    if (!(id in PRESETS)) throw new Error(`no preset "${id}"`);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked just above.
    return PRESETS[id as PresetId];
  };
  const base = presetOf(spec.preset ?? DEFAULT_PRESET);
  const width = spec.width ?? base.width;
  const height = spec.height ?? base.height;
  let twin: { name: string; width: number; height: number } | null = null;
  if (spec.twin === 'none') twin = null;
  else if (spec.twin) twin = presetOf(spec.twin);
  else if (width >= 1024) twin = PRESETS.phone;
  else if (width <= 480) twin = PRESETS.desktop;
  const section = spec.section ? page.sections.find((s) => s.id === spec.section) : undefined;
  if (spec.section && !section) throw new Error(`no section "${spec.section}" on page "${page.id}"`);
  const boxes = section
    ? [...page.frames, ...page.images].filter((i) => i.section === section.id)
    : [...page.frames, ...page.images, ...page.sections];
  const right = boxes.length ? Math.max(...boxes.map((b) => b.x + b.width)) : null;
  let autoX = right === null ? 0 : right + GROUP_GAP;
  let autoY = boxes.length ? Math.min(...boxes.map((b) => b.y)) : 0;
  if (section) {
    autoX = right === null ? section.x + SECTION_PAD : right + GROUP_GAP;
    autoY = section.y + SECTION_PAD;
  }
  const x = spec.x ?? autoX;
  const y = spec.y ?? autoY;
  const name = spec.name ?? spec.url;
  const main: Frame = { id: newId(), name, url: spec.url, x, y, width, height, z: 0 };
  if (section) main.section = section.id;
  if (spec.variant) main.variant = spec.variant;
  const changes: Change[] = [{ op: 'addFrame', page: page.id, frame: main }];
  const ids = [main.id];
  let groupRight = x + width;
  let groupBottom = y + height;
  if (twin) {
    const t: Frame = {
      ...main,
      id: newId(),
      name: `${name} · ${twin.name}`,
      x: x + width + GAP,
      width: twin.width,
      height: twin.height,
      twinOf: main.id,
    };
    groupRight = t.x + t.width;
    groupBottom = Math.max(groupBottom, y + t.height);
    ids.push(t.id);
    changes.push({ op: 'addFrame', page: page.id, frame: t });
  }
  if (section) {
    const needW = groupRight + SECTION_PAD - section.x;
    const needH = groupBottom + SECTION_PAD - section.y;
    const set = {
      ...(needW > section.width ? { width: needW } : {}),
      ...(needH > section.height ? { height: needH } : {}),
    };
    if (Object.keys(set).length) changes.push({ op: 'updateSection', id: section.id, set });
  }
  return { changes, ids };
}

// ---- The open canvases (open.rs)

/** A new canvas: one empty page. */
export function blankCanvas(): Canvas {
  return {
    version: 1,
    background: 'auto',
    pages: [{ id: 'page-1', name: 'Page 1', sections: [], frames: [], images: [] }],
    picks: {},
    comments: [],
    proofs: [],
  };
}

type Entry = { author: string; label: string; before: Canvas; after: Canvas; at: number };
type Open = { canvas: Canvas; exists: boolean; history: Entry[]; cursor: number; revision: number };
type Made = { author: string; label: string; touched: string[] };

export class BrowserCanvases {
  private open_ = new Map<string, Open>();
  private readonly seed: (root: string) => Canvas | null;
  private readonly emit: (state: CanvasState) => void;
  readonly newId: () => string;

  constructor(
    opts: {
      /** The canvas a root starts with; none is a blank one, as a missing file. */
      seed?: (root: string) => Canvas | null;
      emit?: (state: CanvasState) => void;
      newId?: () => string;
    } = {},
  ) {
    this.seed = opts.seed ?? (() => null);
    this.emit = opts.emit ?? (() => {});
    this.newId = opts.newId ?? (() => crypto.randomUUID().replace(/-/g, '').slice(0, 8));
  }

  private get(root: string): Open {
    let open = this.open_.get(root);
    if (!open) {
      const seeded = this.seed(root);
      open = { canvas: seeded ?? blankCanvas(), exists: seeded !== null, history: [], cursor: 0, revision: 0 };
      this.open_.set(root, open);
    }
    return open;
  }

  private state(root: string, open: Open, made: Made | null): CanvasState {
    return {
      root,
      file: `${root}/${CANVAS_FILE}`,
      exists: open.exists,
      revision: open.revision,
      canvas: structuredClone(open.canvas),
      broken: null,
      canUndo: open.cursor > 0,
      canRedo: open.cursor < open.history.length,
      author: made?.author ?? null,
      label: made?.label ?? null,
      touched: made?.touched ?? [],
    };
  }

  private changed(root: string, open: Open, made: Made): CanvasState {
    open.revision += 1;
    open.exists = true;
    const state = this.state(root, open, made);
    this.emit(state);
    return state;
  }

  open(root: string): CanvasState {
    return this.state(root, this.get(root), null);
  }

  /** The canvas of `root` if it was opened, without opening it (nor seeding it): null otherwise. */
  peek(root: string): Canvas | null {
    const open = this.open_.get(root);
    return open ? structuredClone(open.canvas) : null;
  }

  apply(root: string, author: string, label: string, changes: Change[]): CanvasState {
    const open = this.get(root);
    if (changes.length === 0) return this.state(root, open, null);
    const next = applyChanges(open.canvas, changes);
    open.history = open.history.slice(0, open.cursor);
    open.history.push({ author, label, before: open.canvas, after: next, at: Date.now() });
    open.history = open.history.slice(-HISTORY_CAP);
    open.cursor = open.history.length;
    open.canvas = next;
    return this.changed(root, open, { author, label, touched: touchedBy(changes) });
  }

  undo(root: string): CanvasState {
    return this.step(root, true);
  }

  redo(root: string): CanvasState {
    return this.step(root, false);
  }

  private step(root: string, back: boolean): CanvasState {
    const open = this.get(root);
    const index = back ? open.cursor - 1 : open.cursor;
    const entry = open.history[index];
    if (!entry) throw new Error(back ? 'Nothing to undo.' : 'Nothing to redo.');
    const next = back ? entry.before : entry.after;
    const touched = changedIds(open.canvas, next);
    open.canvas = next;
    open.cursor = back ? index : index + 1;
    return this.changed(root, open, {
      author: entry.author,
      label: `${back ? 'Undo' : 'Redo'} ${entry.label}`,
      touched,
    });
  }

  history(root: string): HistoryItem[] {
    const open = this.open_.get(root);
    if (!open) return [];
    return open.history.map((e, i) => ({ author: e.author, label: e.label, at: e.at, undone: i >= open.cursor }));
  }

  /** Adds a frame and its twin, as `design_frame_add` does. */
  addFrame(root: string, spec: NewFrame): { state: CanvasState; ids: string[] } {
    const { changes, ids } = frameChanges(this.get(root).canvas, spec, this.newId);
    const state = this.apply(root, 'you', ids.length === 1 ? 'Add a frame' : 'Add frames', changes);
    return { state, ids };
  }
}

// ---- Captures, thumbnails and assets (media.rs), kept as data URLs

function slug(text: string, fallback: string): string {
  const out = [...text]
    .map((c) => (/[A-Za-z0-9_]/.test(c) ? c : '-'))
    .slice(0, 40)
    .join('')
    .replace(/^-+|-+$/g, '');
  return out || fallback;
}

function sniff(bytes: Uint8Array): { ext: string; mime: string } | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return { ext: 'png', mime: 'image/png' };
  if (starts(0xff, 0xd8, 0xff)) return { ext: 'jpg', mime: 'image/jpeg' };
  if (starts(0x47, 0x49, 0x46, 0x38)) return { ext: 'gif', mime: 'image/gif' };
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45)
    return { ext: 'webp', mime: 'image/webp' };
  if (new TextDecoder().decode(bytes.slice(0, 2048)).toLowerCase().includes('<svg')) {
    return { ext: 'svg', mime: 'image/svg+xml' };
  }
  return null;
}

function dataUrl(bytes: Uint8Array, mime: string): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(binary)}`;
}

/** The images of the browser's designs, by root and path below it. */
export class BrowserMedia {
  private files = new Map<string, string>();

  save(
    root: string,
    kind: 'capture' | 'thumbnail' | 'asset',
    bytes: Uint8Array,
    meta: { frame?: string; name?: string },
  ) {
    const type = sniff(bytes);
    if (kind !== 'asset' && type?.ext !== 'png') throw new Error('That is not a PNG image.');
    if (!type) throw new Error('That is not a png, jpeg, gif, webp or svg image.');
    let file: string;
    if (kind === 'capture')
      file = `${CAPTURES_DIR}/${slug(meta.name ?? '', 'capture')}-${crypto.randomUUID().slice(0, 8)}.png`;
    else if (kind === 'thumbnail') file = `${CAPTURES_DIR}/thumb-${slug(meta.frame ?? '', 'frame')}.png`;
    else file = `${ASSETS_DIR}/${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}.${type.ext}`;
    this.files.set(`${root}/${file}`, dataUrl(bytes, type.mime));
    return file;
  }

  url(root: string, file: string): string {
    const url = this.files.get(`${root}/${file}`);
    if (!url) throw new Error(`Could not read ${file}: it does not exist.`);
    return url;
  }
}

// ---- The fake design server

/** The browser demo's running dev server for `folder`: its frames show the static Halden Store pages. */
export function demoServer(folder: string): ServerStatus {
  return {
    state: 'running',
    folder,
    command: 'pnpm dev',
    upstream: 'http://localhost:3000',
    proxy: DEMO_PROXY,
    terminal: null,
    log: [
      '> @halden/web@2.5.0 dev',
      '> next dev --turbopack',
      '',
      '   ▲ Next.js 15.3.2 (Turbopack)',
      '   - Local:        http://localhost:3000',
      '',
      ' ✓ Ready in 1182ms',
      ' ✓ Compiled /checkout in 612ms',
      ' GET /checkout 200 in 688ms',
      ' ✓ Compiled /variants/checkout-b in 204ms',
      ' GET /variants/checkout-b 200 in 231ms',
    ],
    error: null,
    exitCode: null,
  };
}

/** A design server that is not running in `folder`. */
export function stoppedServer(folder: string): ServerStatus {
  return {
    state: 'stopped',
    folder,
    command: '',
    upstream: null,
    proxy: null,
    terminal: null,
    log: [],
    error: null,
    exitCode: null,
  };
}

// ---- The browser's events, in place of Tauri's (events.ts subscribes here outside the app)

function hub<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    on(listener: (value: T) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(value: T) {
      for (const listener of [...listeners]) listener(value);
    },
  };
}

export const browserDesignEvents = {
  canvas: hub<CanvasState>(),
  server: hub<ServerStatus>(),
  capture: hub<CaptureRequest>(),
  run: hub<ServerRun>(),
};
