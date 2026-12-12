import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';

import { isLocked } from '@/lib/design/edits';
import type { Change, Doc } from '@/lib/design/types';
import { notify } from '@/lib/notify';

/** The inline styles editing changes on the text's element, put back when it ends. */
const STYLES = ['userSelect', 'webkitUserSelect', 'whiteSpace', 'outline', 'cursor', 'minWidth'] as const;

type Editing = {
  id: string;
  el: HTMLElement;
  original: string;
  /** React's own children of the element and their text, put back so React keeps owning what it rendered. */
  nodes: ChildNode[];
  values: (string | null)[];
  styles: Record<(typeof STYLES)[number], string>;
  stop: () => void;
};

/**
 * Editing a text node in place: its rendered element turns `contentEditable` (plain text only). ⌘Enter or leaving it
 * commits a `set text`, Escape cancels. While it lasts, its keys stay inside it, so the canvas's own keys and the
 * Design commands are inert. React's text node is put back as it was before the edit is applied, so React goes on
 * updating the element it rendered.
 */
export function useTextEdit({
  world,
  box,
  doc,
  readOnly,
  apply,
}: {
  world: RefObject<HTMLDivElement | null>;
  /** The canvas, focused again after ⌘Enter or Escape. */
  box: RefObject<HTMLDivElement | null>;
  doc: Doc;
  readOnly: boolean;
  apply: (label: string, changes: Change[]) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const current = useRef<Editing | null>(null);
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const docRef = useRef(doc);
  docRef.current = doc;

  const finish = useCallback(
    (commit: boolean, refocus: boolean) => {
      const e = current.current;
      if (!e) return;
      current.current = null;
      e.stop();
      let value = e.el.innerText;
      // Plain-text editing may leave a trailing line break the user did not type.
      if (value.endsWith('\n') && !e.original.endsWith('\n')) value = value.slice(0, -1);
      e.el.removeAttribute('contenteditable');
      for (const key of STYLES) e.el.style[key] = e.styles[key];
      e.el.replaceChildren(...e.nodes);
      e.nodes.forEach((node, i) => {
        node.nodeValue = e.values[i] ?? null;
      });
      setEditing(null);
      if (refocus) box.current?.focus({ preventScroll: true });
      // Removed by someone else meanwhile (its element going may be what blurred it): nothing to save.
      if (!docRef.current.nodes[e.id]) {
        notify.info('The text was removed while you were editing it', 'Someone else changed the design meanwhile.');
        return;
      }
      if (commit && value !== e.original) {
        void applyRef.current('Edit text', [{ op: 'set', id: e.id, attr: 'text', value }]);
      }
    },
    [box],
  );

  /** Starts editing text node `id`; false when it cannot be (not text, locked, read-only, not drawn). */
  const start = useCallback(
    (id: string): boolean => {
      const node = doc.nodes[id];
      if (readOnly || node?.type !== 'text' || isLocked(doc, id)) return false;
      const el = world.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`);
      if (!el) return false;
      finish(true, false);
      const nodes = [...el.childNodes];
      const { userSelect, webkitUserSelect, whiteSpace, outline, cursor, minWidth } = el.style;
      const styles = { userSelect, webkitUserSelect, whiteSpace, outline, cursor, minWidth };
      try {
        el.contentEditable = 'plaintext-only';
      } catch {
        el.contentEditable = 'true';
      }
      el.style.userSelect = 'text';
      el.style.webkitUserSelect = 'text';
      el.style.whiteSpace = 'pre-wrap';
      el.style.outline = 'none';
      el.style.cursor = 'text';
      el.style.minWidth = '1px';
      const onKeyDown = (e: KeyboardEvent) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          finish(false, true);
        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          finish(true, true);
        }
      };
      const onBlur = () => finish(true, false);
      el.addEventListener('keydown', onKeyDown);
      el.addEventListener('blur', onBlur);
      current.current = {
        id,
        el,
        original: node.text ?? '',
        nodes,
        values: nodes.map((n) => n.nodeValue),
        styles,
        stop: () => {
          el.removeEventListener('keydown', onKeyDown);
          el.removeEventListener('blur', onBlur);
        },
      };
      setEditing(id);
      el.focus({ preventScroll: true });
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return true;
    },
    [doc, readOnly, world, finish],
  );

  /** Whether an event's target is inside the text being edited: the canvas leaves those presses to it. */
  const owns = useCallback((target: EventTarget | null) => {
    const e = current.current;
    return !!e && target instanceof Node && e.el.contains(target);
  }, []);

  // A text removed by someone else while it is edited: the edit ends without a batch (blur may never come).
  useEffect(() => {
    const e = current.current;
    if (!e || doc.nodes[e.id]) return;
    finish(false, false);
  }, [doc, finish]);

  // Leaving the canvas (another file, another view) keeps what was typed.
  useEffect(() => () => finish(true, false), [finish]);

  return { editing, start, owns };
}
