/*
 * Interact mode: the frames' shields are lifted and the pointer goes into the pages (click a link, scroll, type), as in
 * Figma's prototype mode. The toolbar's toggle turns it on until it is turned off; holding Z turns it on while Z is
 * down. Escape leaves it either way. Pure, no DOM.
 */

export type InteractState = {
  /** Turned on with the toolbar's toggle. */
  sticky: boolean;
  /** Z is held down. */
  held: boolean;
};

export type InteractEvent =
  | { type: 'toggle' }
  /**
   * A key pressed on the canvas (`key` is its code, `KeyZ`, or its letter); `modifier` is ⌘, ⌃ or ⌥ held, `field` a
   * text field focused.
   */
  | { type: 'keydown'; key: string; modifier: boolean; field: boolean; repeat: boolean }
  | { type: 'keyup'; key: string }
  | { type: 'escape' }
  /** The canvas lost the keys (the window went to the back): a hold cannot see Z's release any more. */
  | { type: 'blur' };

export const INTERACT_OFF: InteractState = { sticky: false, held: false };

export const interacting = (s: InteractState) => s.sticky || s.held;

/** Z by its physical key (`KeyZ`, whatever the layout) or, for a plain key, by its letter. */
const isZ = (key: string) => key === 'KeyZ' || key.toLowerCase() === 'z';
/** ⌘ let go: macOS sends no keyup for a letter released while ⌘ is down, so this ends a hold too. */
const isMeta = (key: string) => key === 'Meta' || key === 'MetaLeft' || key === 'MetaRight';

/** The state after `event`; the same object when nothing changes. */
export function interactNext(s: InteractState, event: InteractEvent): InteractState {
  let next = s;
  switch (event.type) {
    case 'toggle':
      next = { sticky: !interacting(s), held: false };
      break;
    case 'keydown':
      if (isZ(event.key) && !event.modifier && !event.field && !event.repeat) next = { ...s, held: true };
      break;
    case 'keyup':
      if (isZ(event.key) || isMeta(event.key)) next = { ...s, held: false };
      break;
    case 'escape':
      next = INTERACT_OFF;
      break;
    case 'blur':
      next = { ...s, held: false };
      break;
  }
  return next.sticky === s.sticky && next.held === s.held ? s : next;
}
