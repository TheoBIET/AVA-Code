// Keeping Tab inside a modal dialog: the focus cycles through its controls and never reaches what is behind it.

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/**
 * Where Tab (or ⇧Tab with `back`) must send the focus among `count` controls from the one at `current` (-1: none of
 * them): the other end when it would leave them, null when the browser's own move stays inside.
 */
export function trappedIndex(count: number, current: number, back: boolean): number | null {
  if (count === 0) return null;
  if (current < 0) return back ? count - 1 : 0;
  if (back && current === 0) return count - 1;
  if (!back && current === count - 1) return 0;
  return null;
}

/** A keydown handler for a dialog's root: Tab and ⇧Tab cycle inside it. */
export function trapTab(e: { key: string; shiftKey: boolean; preventDefault: () => void }, root: HTMLElement | null) {
  if (e.key !== 'Tab' || !root) return;
  const controls = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
  const at = document.activeElement instanceof HTMLElement ? controls.indexOf(document.activeElement) : -1;
  const next = trappedIndex(controls.length, at, e.shiftKey);
  if (next === null) return;
  e.preventDefault();
  controls[next]?.focus();
}
