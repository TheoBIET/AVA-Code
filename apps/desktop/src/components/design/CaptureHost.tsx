import { toPng } from 'html-to-image';
import { useEffect, useMemo, useRef, useState } from 'react';

import { api } from '@/lib/api';
import { onDesignCapture } from '@/lib/design/events';
import { fontFamiliesOf } from '@/lib/design/fonts';
import { chainOf } from '@/lib/design/selection';
import { ownMaps } from '@/lib/design/share';
import { mergeTokens } from '@/lib/design/tokens';
import type { CaptureRequest, CaptureSource, Doc } from '@/lib/design/types';
import { useDesignFonts } from '@/lib/design/useDesignFonts';

import { ErrorBoundary } from '../ErrorBoundary';
import { NodeView } from './NodeView';

/** The longest a screenshot may take, fonts and images included: the backend gives up at 15 s. */
const TIMEOUT_MS = 8000;
/** How long images are waited for before the screenshot is taken with what has arrived. */
const IMAGES_MS = 5000;
/** The PNG's pixel ratio, lowered so its long side stays within `MAX_SIDE`. */
const RATIO = 2;
const MAX_SIDE = 2400;

type Outcome = { png: string; width: number; height: number } | { error: string };
type Job = { request: CaptureRequest; source: CaptureSource; done: (outcome: Outcome) => void };

function message(e: unknown): string {
  if (typeof e === 'string') return e;
  return e instanceof Error ? e.message : String(e);
}
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** How many images the node and what is drawn below it will show (hidden nodes are not drawn). */
function imagesIn(doc: Doc, id: string, depth = 0): number {
  const node = doc.nodes[id];
  if (!node || node.visible === false || depth > 64) return 0;
  return (
    (node.type === 'image' && node.src ? 1 : 0) +
    (node.children ?? []).reduce((n, c) => n + imagesIn(doc, c, depth + 1), 0)
  );
}

/** Resolves when the image has loaded or failed. */
const settled = (img: HTMLImageElement) =>
  img.complete
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        img.addEventListener('load', () => resolve(), { once: true });
        img.addEventListener('error', () => resolve(), { once: true });
      });

/** Waits for the fonts and the images the node shows, then takes its PNG at the largest ratio the size allows. */
async function capture(root: HTMLElement, doc: Doc, node: string): Promise<Outcome> {
  // The fonts the design asks for are linked a moment after it renders: let that happen, then wait for them.
  await pause(50);
  await Promise.all(
    [...document.querySelectorAll<HTMLLinkElement>('link[data-design-font]')]
      .filter((link) => !link.sheet)
      .map(
        (link) =>
          new Promise<void>((resolve) => {
            link.addEventListener('load', () => resolve(), { once: true });
            link.addEventListener('error', () => resolve(), { once: true });
          }),
      ),
  );
  await document.fonts.ready;

  const wanted = imagesIn(doc, node);
  const target = (): HTMLElement | null => root.querySelector(`[data-node-id="${CSS.escape(node)}"]`);
  const until = Date.now() + IMAGES_MS;
  while (Date.now() < until && root.querySelectorAll('img').length < wanted) await pause(30);
  const el = target();
  if (!el) return { error: 'That node is not drawn: is it hidden?' };
  await Promise.all([...el.querySelectorAll('img'), ...(el instanceof HTMLImageElement ? [el] : [])].map(settled));

  const box = el.getBoundingClientRect();
  const width = Math.round(box.width);
  const height = Math.round(box.height);
  if (width === 0 || height === 0) return { error: 'That node has no size to take a picture of.' };
  const pixelRatio = Math.min(RATIO, MAX_SIDE / Math.max(width, height));
  // A design is drawn in its own colours; paper white shows through where a node has no fill.
  const url = await toPng(el, { pixelRatio, backgroundColor: '#ffffff', width, height });
  return { png: url.slice(url.indexOf(',') + 1), width, height };
}

/** The node rendered off-screen in the light theme, and the screenshot taken of it once it has settled. */
function Shot({ job }: { job: Job }) {
  const { state, repoTokens } = job.source;
  const doc = useMemo(() => ownMaps(state.doc), [state.doc]);
  const tokens = useMemo(() => mergeTokens(doc.tokens, repoTokens), [doc, repoTokens]);
  useDesignFonts(useMemo(() => fontFamiliesOf(doc, tokens, 'light'), [doc, tokens]));
  const box = useRef<HTMLDivElement>(null);
  const screen = chainOf(doc, job.request.node)[0];

  useEffect(() => {
    const root = box.current;
    if (!root) return;
    capture(root, doc, job.request.node).then(job.done, (e) => job.done({ error: message(e) }));
  }, [job, doc]);

  return (
    <div
      ref={box}
      aria-hidden
      className="pointer-events-none"
      style={{
        position: 'fixed',
        left: -100000,
        top: 0,
        color: '#000',
        fontFamily: 'system-ui',
        fontSize: 16,
        lineHeight: 'normal',
        fontWeight: 400,
        letterSpacing: 'normal',
      }}
    >
      {screen && <NodeView doc={doc} id={screen} tokens={tokens} mode="light" projectId="" file={state.file} />}
    </div>
  );
}

/**
 * Answers the backend's screenshot requests (`ava://design-capture`, asked by an agent's `design_screenshot`): it
 * renders the node's screen off-screen with the design's tokens in the light theme, whether or not the Design view is
 * open, and sends back a PNG. One request at a time; any failure goes back as the reason.
 */
export function CaptureHost() {
  const [job, setJob] = useState<Job | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let live = true;
    const handle = async (request: CaptureRequest) => {
      let outcome: Outcome;
      try {
        const source = await api.designOpenPath(request.file);
        outcome = await Promise.race([
          new Promise<Outcome>((done) => live && setJob({ request, source, done })),
          pause(TIMEOUT_MS).then((): Outcome => ({ error: 'The screenshot took too long.' })),
        ]);
      } catch (e) {
        outcome = { error: message(e) };
      }
      if (live) setJob(null);
      const ok = 'png' in outcome ? outcome : null;
      const error = 'error' in outcome ? outcome.error : null;
      await api
        .designCaptureDone(request.requestId, ok?.png ?? null, error, ok?.width ?? null, ok?.height ?? null)
        .catch(() => {});
    };
    const off = onDesignCapture((request) => {
      queue.current = queue.current.then(() => handle(request));
    });
    return () => {
      live = false;
      off();
    };
  }, []);

  // A design that cannot render still gets its answer: the error goes back to the agent.
  return job ? (
    <ErrorBoundary
      key={job.request.requestId}
      label="The screenshot"
      fallback={null}
      onError={(e) => job.done({ error: `The design could not be drawn: ${e.message}` })}
    >
      <Shot job={job} />
    </ErrorBoundary>
  ) : null;
}
