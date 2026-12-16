import { language } from '@codemirror/language';
import type { Extension, Text } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { showMinimap } from '@replit/codemirror-minimap';

/** Past this the minimap costs more than it helps: it parses the whole file on its own at each edit. */
const MAX_LINES = 10_000;
const MAX_LENGTH = 1_000_000;

/** The package's greys, as AVA's tokens: quiet until the pointer is on it. */
const theme = EditorView.theme({
  '& .cm-minimap-gutter': { padding: '0', backgroundColor: 'var(--color-panel)' },
  '& .cm-minimap-inner canvas': { opacity: '0.75' },
  '& .cm-minimap-inner:hover canvas': { opacity: '1' },
  '& .cm-minimap-box-shadow': { boxShadow: 'none' },
  '.cm-minimap-overlay-container .cm-minimap-overlay': {
    background: 'var(--color-foreground)',
    opacity: '0.07',
  },
  '.cm-minimap-overlay-container .cm-minimap-overlay:hover': { opacity: '0.12' },
  '.cm-minimap-overlay-container.cm-minimap-overlay-active .cm-minimap-overlay': { opacity: '0.16' },
});

// Made again when the language arrives (it loads after the text): the map is coloured from it.
const map = showMinimap.compute([language], () => ({
  create: () => {
    const dom = document.createElement('div');
    dom.setAttribute('aria-hidden', 'true');
    return { dom };
  },
  displayText: 'blocks',
  showOverlay: 'always',
}));

/**
 * Draws it once it is in (the package waits for the view's next update), and again in a new theme: the map is a
 * canvas, painted with the colours the tokens had, which it reads again at each update of the view.
 */
const followTheme = ViewPlugin.fromClass(
  class {
    frame = 0;
    readonly observer = new MutationObserver(() => this.draw());
    constructor(readonly view: EditorView) {
      this.draw();
      this.observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
    }
    draw() {
      cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => this.view.dispatch({}));
    }
    destroy() {
      cancelAnimationFrame(this.frame);
      this.observer.disconnect();
    }
  },
);

/** The file in small at the right of the editor, to see where you are and go elsewhere; not for very long files. */
export function minimap(doc: Text): Extension {
  if (doc.lines > MAX_LINES || doc.length > MAX_LENGTH) return [];
  return [theme, map, followTheme];
}
