import picker from './annotator.js?raw';
import type { Annotation } from './api';
import { browserEval } from './native';

/** What the page's picker tells AVA: a note saved on an element, or Esc to stop selecting. */
export type PickerEvent = { kind: 'add'; annotation: Omit<Annotation, 'id'> } | { kind: 'exit' };

/** A page's address without its fragment: the markers of a page stay when only its anchor changes. */
export function samePage(a: string, b: string): boolean {
  return a.split('#')[0] === b.split('#')[0];
}

function accent(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--ava-accent').trim();
}

/**
 * Puts the picker in the page (once per document) and tells it whether to select, and the numbered markers of the
 * annotations made on this page. False when the page could not take it (still loading, or out of reach).
 */
export async function syncPicker(
  label: string,
  selecting: boolean,
  markers: { n: number; selector: string }[],
): Promise<boolean> {
  const args = [selecting, markers, accent()].map((v) => JSON.stringify(v)).join(', ');
  const done = await browserEval<boolean>(label, `${picker}\nreturn window.__avaAnnotate.sync(${args});`);
  return done === true;
}

/** The picker's news since it was last asked; null when the page has none (it navigated: the picker is gone). */
export async function pickerEvents(label: string): Promise<PickerEvent[] | null> {
  const events = await browserEval<PickerEvent[]>(
    label,
    'return window.__avaAnnotate ? window.__avaAnnotate.drain() : null;',
  );
  return Array.isArray(events) ? events : null;
}

/** `<ProductCard> button "Add to cart"`: how the panel names an element. */
export function elementLabel(a: Pick<Annotation, 'component' | 'tag' | 'text'>): string {
  const text = a.text ? ` “${a.text.length > 40 ? `${a.text.slice(0, 39)}…` : a.text}”` : '';
  return `${a.component ? `<${a.component}> ` : ''}${a.tag}${text}`;
}
