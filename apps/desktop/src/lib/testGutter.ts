import { type Extension, RangeSet, StateEffect, StateField } from '@codemirror/state';
import { EditorView, GutterMarker, ViewPlugin, gutter } from '@codemirror/view';

import { debugTest } from './testDebug';
import {
  type TestStatus,
  loadTests,
  looksLikeTests,
  runTests,
  statusOf,
  subscribeTests,
  testsInFile,
  testsOf,
} from './testing';

/** Phosphor's bug, in bold as AVA's icons (`ICON_DEFAULTS`), drawn by hand: widgets are plain DOM. */
const BUG =
  'M140,88a16,16,0,1,1,16,16A16,16,0,0,1,140,88ZM100,72a16,16,0,1,0,16,16A16,16,0,0,0,100,72Zm120,72a91.84,91.84,0,0,1-2.34,20.64L236.81,173a12,12,0,0,1-9.62,22l-18-7.85a92,92,0,0,1-162.46,0l-18,7.85a12,12,0,1,1-9.62-22l19.15-8.36A91.84,91.84,0,0,1,36,144v-4H16a12,12,0,0,1,0-24H36v-4a91.84,91.84,0,0,1,2.34-20.64L19.19,83a12,12,0,0,1,9.62-22l18,7.85a92,92,0,0,1,162.46,0l18-7.85a12,12,0,1,1,9.62,22l-19.15,8.36A91.84,91.84,0,0,1,220,112v4h20a12,12,0,0,1,0,24H220ZM60,116H196v-4a68,68,0,0,0-136,0Zm56,94.92V140H60v4A68.1,68.1,0,0,0,116,210.92ZM196,144v-4H140v70.92A68.1,68.1,0,0,0,196,144Z';

function bugIcon(): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 256 256');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', BUG);
  svg.append(path);
  return svg;
}

/**
 * ▶ in the gutter beside each test and suite the Testing view knows in this file: a click runs it. Once run, the mark
 * is its outcome (mint passed, coral failed, a spinner while it runs), and still runs it again. Under the pointer, a
 * bug beside it debugs the test instead.
 */
class TestMarker extends GutterMarker {
  constructor(
    readonly id: string,
    readonly status: TestStatus,
    readonly label: string,
  ) {
    super();
  }
  override eq(other: GutterMarker) {
    return other instanceof TestMarker && other.id === this.id && other.status === this.status;
  }
  override toDOM() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `cm-test-mark cm-test-${this.status}`;
    button.dataset.test = this.id;
    const verb = this.status === 'running' ? 'Running' : 'Run';
    const outcome = { passed: ' (passed)', failed: ' (failed)', skipped: ' (skipped)', running: '', none: '' }[
      this.status
    ];
    button.title = `${verb} ${this.label}${outcome}`;
    button.setAttribute('aria-label', button.title);
    const debug = document.createElement('button');
    debug.type = 'button';
    debug.className = 'cm-test-debug';
    debug.dataset.debug = this.id;
    debug.title = `Debug ${this.label}`;
    debug.setAttribute('aria-label', debug.title);
    debug.append(bugIcon());
    const marks = document.createElement('span');
    marks.className = 'cm-test-marks';
    marks.append(button, debug);
    return marks;
  }
}

const setMarks = StateEffect.define<RangeSet<GutterMarker>>();

const marks = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setMarks)) return effect.value;
    return value.map(tr.changes);
  },
});

const theme = EditorView.baseTheme({
  '.cm-test-gutter .cm-gutterElement': { display: 'flex', alignItems: 'center', justifyContent: 'center' },
  // The bug shows over the line number: the gutter keeps its width.
  '.cm-test-gutter': { width: '16px', overflow: 'visible !important', zIndex: '1' },
  '.cm-test-marks': { position: 'relative', display: 'block' },
  '.cm-test-debug': {
    position: 'absolute',
    left: '14px',
    top: '-3px',
    display: 'none',
    width: '20px',
    height: '20px',
    padding: '0',
    border: 'none',
    borderRadius: '5px',
    background: 'var(--color-panel)',
    color: 'var(--color-muted)',
    cursor: 'pointer',
    placeItems: 'center',
  },
  '.cm-test-marks:hover .cm-test-debug, .cm-test-debug:focus-visible': { display: 'grid' },
  '.cm-test-debug:hover': { color: 'var(--color-danger)' },
  '.cm-test-mark': {
    width: '14px',
    height: '14px',
    padding: '0',
    border: 'none',
    background: 'none',
    cursor: 'pointer',
    position: 'relative',
    display: 'block',
  },
  // ▶ drawn with borders: no font, no image.
  '.cm-test-mark::before': {
    content: '""',
    position: 'absolute',
    left: '4px',
    top: '3px',
    borderLeft: '7px solid var(--color-faint)',
    borderTop: '4px solid transparent',
    borderBottom: '4px solid transparent',
  },
  '.cm-test-mark:hover::before': { borderLeftColor: 'var(--color-success)' },
  '.cm-test-passed::before, .cm-test-failed::before, .cm-test-skipped::before, .cm-test-running::before': {
    border: 'none',
    width: '8px',
    height: '8px',
    left: '3px',
    top: '3px',
    borderRadius: '50%',
  },
  '.cm-test-passed::before': { background: 'var(--color-success)' },
  '.cm-test-failed::before': { background: 'var(--color-danger)' },
  '.cm-test-skipped::before': { background: 'var(--color-faint)' },
  '.cm-test-running::before': {
    background: 'transparent',
    boxShadow: 'inset 0 0 0 1.5px var(--color-accent)',
    borderTopColor: 'transparent',
    animation: 'cm-test-spin 0.9s linear infinite',
  },
  '.cm-test-passed:hover::before, .cm-test-failed:hover::before, .cm-test-skipped:hover::before': {
    borderRadius: '0',
    width: '0',
    height: '0',
    background: 'none',
    left: '4px',
    borderLeft: '7px solid var(--color-success)',
    borderTop: '4px solid transparent',
    borderBottom: '4px solid transparent',
  },
  '@keyframes cm-test-spin': { to: { transform: 'rotate(360deg)' } },
});

/** The gutter of a file's tests, for a project; it asks for the project's tests when the file looks like tests. */
export function testGutter(projectId: string, path: string): Extension {
  const refresh = (view: EditorView) => {
    const state = testsOf(projectId);
    const nodes = testsInFile(projectId, path);
    const doc = view.state.doc;
    const ranges = nodes
      .filter((n) => n.line !== null && n.line <= doc.lines)
      .sort((a, b) => (a.line ?? 0) - (b.line ?? 0))
      .filter((n, i, all) => i === 0 || all[i - 1]?.line !== n.line)
      .map((n) => new TestMarker(n.id, statusOf(n, state.results), n.label).range(doc.line(n.line ?? 1).from));
    view.dispatch({ effects: setMarks.of(RangeSet.of(ranges)) });
  };
  const plugin = ViewPlugin.define((view) => {
    if (looksLikeTests(path, view.state.doc.toString())) void loadTests(projectId);
    // Only what the marks show: the tests found and their results, not the output as it streams.
    let last: unknown[] = [];
    const unsubscribe = subscribeTests(() => {
      const state = testsOf(projectId);
      if (state.runners === last[0] && state.results === last[1]) return;
      last = [state.runners, state.results];
      // Not inside another update.
      queueMicrotask(() => {
        if (view.dom.isConnected) refresh(view);
      });
    });
    queueMicrotask(() => refresh(view));
    return { destroy: unsubscribe };
  });
  return [
    marks,
    plugin,
    theme,
    gutter({
      class: 'cm-test-gutter',
      markers: (view) => view.state.field(marks),
      domEventHandlers: {
        mousedown(_view, _block, event) {
          const target = event.target instanceof Element ? event.target.closest('.cm-test-mark, .cm-test-debug') : null;
          if (!(target instanceof HTMLElement)) return false;
          const id = target.dataset.debug ?? target.dataset.test;
          const node = testsInFile(projectId, path).find((n) => n.id === id);
          if (node && target.dataset.debug) void debugTest(projectId, node);
          else if (node) void runTests(projectId, [node]);
          event.preventDefault();
          return true;
        },
      },
    }),
  ];
}
