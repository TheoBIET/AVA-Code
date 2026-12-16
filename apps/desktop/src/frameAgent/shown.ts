// When a page has something to show: until then the canvas keeps its own cover over the frame, never a white page.

/** What is looked at in a page, nearest the top first, before giving up until the next look. */
const MAX_NODES = 600;
/** Drawn by themselves, with nothing in them to read. */
const DRAWN = new Set(['IMG', 'SVG', 'CANVAS', 'VIDEO', 'PICTURE', 'INPUT', 'BUTTON', 'IFRAME']);
const UNDRAWN = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META']);

export type ShownDeps<T> = {
  tag: (el: T) => string;
  childrenOf: (el: T) => T[];
  /** It has text of its own (not only its children's). */
  ownText: (el: T) => boolean;
  /** It takes room on the page and is not hidden. */
  visible: (el: T) => boolean;
};

/** Whether the page under `body` draws anything: a text, an image, a control. */
export function showsSomething<T>(body: T, deps: ShownDeps<T>): boolean {
  const queue = [body];
  for (let i = 0; i < queue.length && i < MAX_NODES; i++) {
    const el = queue[i] as T;
    const tag = deps.tag(el).toUpperCase();
    if (UNDRAWN.has(tag)) continue;
    if ((DRAWN.has(tag) || deps.ownText(el)) && deps.visible(el)) return true;
    if (!DRAWN.has(tag)) queue.push(...deps.childrenOf(el));
  }
  return false;
}
