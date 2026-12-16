import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { errorMessage } from '@/lib/api';
import { queueAsk } from '@/lib/design/asks';
import type { CanvasOutgoing } from '@/lib/design/captures';
import {
  type AgentReports,
  anchorOf,
  commentPins,
  newComment,
  pageReloaded,
  pagesLetGo,
  type PinView,
  reopenRefused,
  trackedAnchors,
} from '@/lib/design/comments';
import type { EditQueue } from '@/lib/design/editQueue';
import type { Point } from '@/lib/design/geometry';
import { pinPoint } from '@/lib/design/pins';
import { commentPrompt, elementPrompt } from '@/lib/design/prompts';
import { afterChange, beforeChange, commentProof, openProof, proofTaskComment } from '@/lib/design/proofs';
import type { ElementFacts, FrameMessage } from '@/lib/design/protocol';
import type { Canvas, Change, Frame, Page, ServerStatus } from '@/lib/design/types';
import { notify } from '@/lib/notify';

import type { ElementSelection } from './Inspector';
import { keepCapture, type ShotFrame } from './shots';
import { liveFrame } from './useFrameBridge';

const NONE: { id: string; path: string }[] = [];
/** The id the selected element is tracked by, beside the comments'. */
const SELECTED = 'ava:selected';

type Composer = {
  key: string;
  frameId: string;
  facts: ElementFacts;
  /** The capture's file: undefined while it is taken, null when it could not be. */
  capture: string | null | undefined;
  error: string | null;
  /** The text it opens with: a comment that was refused comes back with it. */
  draft?: string;
};

/**
 * The review side of the canvas: the element selected in a frame's page, the comments' pins (from what the frame agents
 * track), the comment being written, the thread and the proof open, and their actions (comment, reply, resolve,
 * capture before and after, ask an agent). Everything it keeps goes through `queue`, one batch per action.
 */
export function useReview({
  projectId,
  root,
  page,
  canvas,
  mounted,
  queue,
  newId,
  onTaskComment,
  server,
}: {
  projectId: string;
  root: string;
  /** The design server, for captures of frames whose page isn't live. */
  server: ServerStatus | null;
  page: Page | undefined;
  canvas: Canvas;
  /** The frames holding a live page. */
  mounted: Set<string>;
  queue: EditQueue;
  newId: () => string;
  /** A proof attached to a task got its after: the task hears of it. */
  onTaskComment: (taskId: string, body: string) => void;
}) {
  const [element, setElement] = useState<ElementSelection | null>(null);
  const [reports, setReports] = useState<AgentReports>({ tracked: {}, scrolls: {} });
  const { tracked, scrolls } = reports;
  const [composer, setComposer] = useState<Composer | null>(null);
  const [thread, setThread] = useState<string | null>(null);
  const [proof, setProof] = useState<string | null>(null);
  // Comments sent whose capture or save is still on its way: not in the edit queue yet.
  const [posting, setPosting] = useState(0);
  // The comment tool (or "Comment here") clicked in this frame: its next selected element gets the composer.
  const pendingComment = useRef<string | null>(null);
  const capture = useRef<Promise<string | null> | null>(null);

  const send = useCallback(
    (frameId: string, message: CanvasOutgoing) => liveFrame(root, frameId)?.send(message),
    [root],
  );
  const frameOf = useCallback((id: string) => page?.frames.find((f) => f.id === id), [page]);
  /** Where a capture of `frameId` is taken. */
  const shotOf = useCallback(
    (frameId: string): ShotFrame | null => {
      const frame = page?.frames.find((f) => f.id === frameId);
      return frame ? { root, frame, server } : null;
    },
    [page, root, server],
  );

  // A frame that lets its page go forgets what its agent tracked; its last scroll stays for its pins, as its thumbnail
  // shows the page scrolled that far.
  useEffect(() => {
    setReports((r) => pagesLetGo(r, mounted));
  }, [mounted]);

  /** Opens the composer on an element, capturing it (2×) as it opens. */
  const startComment = useCallback(
    (frameId: string, facts: ElementFacts) => {
      const key = newId();
      setElement({ frameId, facts });
      setThread(null);
      setComposer({ key, frameId, facts, capture: undefined, error: null });
      capture.current = keepCapture(
        projectId,
        shotOf(frameId),
        { kind: 'element', path: facts.path },
        facts.component ?? facts.tag,
      ).then(
        (file) => {
          setComposer((c) => (c?.key === key ? { ...c, capture: file } : c));
          return file;
        },
        (e: unknown) => {
          setComposer((c) => (c?.key === key ? { ...c, capture: null, error: errorMessage(e) } : c));
          return null;
        },
      );
    },
    [newId, projectId, shotOf],
  );
  const startRef = useRef(startComment);
  startRef.current = startComment;

  /** What a frame agent says of its page's elements. */
  const onFrameMessage = useCallback((frameId: string, message: FrameMessage) => {
    switch (message.type) {
      case 'selected':
        if (message.facts) {
          if (pendingComment.current === frameId) {
            pendingComment.current = null;
            startRef.current(frameId, message.facts);
          } else {
            setElement({ frameId, facts: message.facts });
          }
        } else if (!message.additive) {
          setElement((e) => (e?.frameId === frameId ? null : e));
          if (pendingComment.current === frameId) pendingComment.current = null;
        }
        break;
      case 'ready':
        // A new page (a reload, a link followed): the previous one's rects and scroll no longer hold.
        setReports((r) => pageReloaded(r, frameId));
        break;
      case 'anchors':
        setReports((r) => ({ ...r, tracked: { ...r.tracked, [frameId]: message.rects } }));
        break;
      case 'scroll':
        setReports((r) => ({ ...r, scrolls: { ...r.scrolls, [frameId]: { x: message.x, y: message.y } } }));
        break;
      default:
        break;
    }
  }, []);

  /** Asks the frame's agent for the element at `at` (frame coordinates); with `comment`, the composer opens on it. */
  const pickElement = useCallback(
    (frame: Frame, at: Point, additive: boolean, comment: boolean) => {
      if (!liveFrame(root, frame.id)) {
        if (comment) notify.info('The page isn’t live yet', 'Wait for it to load, then click again.');
        return;
      }
      pendingComment.current = comment ? frame.id : null;
      send(frame.id, { type: 'select', x: at.x, y: at.y, additive });
    },
    [root, send],
  );

  const elementRef = useRef(element);
  elementRef.current = element;
  const clearElement = useCallback(() => {
    const e = elementRef.current;
    if (e) send(e.frameId, { type: 'clearSelection' });
    setElement(null);
  }, [send]);

  const sendComment = useCallback(
    async (body: string) => {
      const c = composer;
      if (!c) return;
      setComposer(null);
      setPosting((n) => n + 1);
      try {
        const file = c.capture !== undefined ? c.capture : await (capture.current ?? Promise.resolve(null));
        const id = newId();
        const done = await queue.run('Comment', () => [
          { op: 'addComment', comment: newComment(id, c.frameId, c.facts, file, body, Date.now()) },
        ]);
        if (done) setThread(id);
        // Refused: its text is not lost.
        else setComposer((now) => reopenRefused(now, { ...c, capture: file }, body, newId()));
      } finally {
        setPosting((n) => n - 1);
      }
    },
    [composer, newId, queue],
  );

  const edit = useCallback((label: string, changes: Change[]) => queue.run(label, () => changes), [queue]);

  const comment = thread ? canvas.comments.find((c) => c.id === thread) : undefined;
  const threadActions = useMemo(() => {
    if (!comment) return null;
    const frame = frameOf(comment.frame);
    const number = canvas.comments.indexOf(comment) + 1;
    return {
      onReply: (body: string) =>
        void edit('Reply', [
          {
            op: 'replyComment',
            id: comment.id,
            reply: { id: newId(), author: 'you', body: body.trim(), at: Date.now() },
          },
        ]),
      onResolve: (resolved: boolean) =>
        void edit(resolved ? 'Resolve a comment' : 'Reopen a comment', [
          { op: 'resolveComment', id: comment.id, resolved },
        ]),
      onDelete: () => {
        setThread(null);
        void edit('Delete a comment', [{ op: 'removeComment', id: comment.id }]);
      },
      onCaptureAfter: async () => {
        if (!comment.anchor) return;
        try {
          const file = await keepCapture(
            projectId,
            shotOf(comment.frame),
            { kind: 'element', path: comment.anchor.path },
            `${comment.anchor.component ?? 'element'}-after`,
          );
          const id = newId();
          const change = commentProof(id, comment, file, Date.now());
          if (change && (await edit('Capture after', [change]))) setProof(id);
        } catch (e) {
          notify.error('Couldn’t capture the after', e);
        }
      },
      onAsk: (ask: string) => {
        if (!frame) return;
        queueAsk({ projectId, folder: root, prompt: commentPrompt(frame, comment, ask), title: `Comment ${number}` });
      },
    };
  }, [comment, canvas.comments, edit, frameOf, newId, projectId, root, shotOf]);

  /** The element's actions in the right panel. */
  const captureBefore = useCallback(async () => {
    if (!element) return;
    const { frameId, facts } = element;
    try {
      const file = await keepCapture(
        projectId,
        shotOf(frameId),
        { kind: 'element', path: facts.path },
        `${facts.component ?? facts.tag}-before`,
      );
      await edit('Capture before', [beforeChange(newId(), frameId, facts.path, file, Date.now())]);
      notify.success('Captured the before', 'Change the page, then capture after.');
    } catch (e) {
      notify.error('Couldn’t capture the before', e);
    }
  }, [edit, element, newId, projectId, shotOf]);

  const captureAfter = useCallback(async () => {
    if (!element) return;
    const { frameId, facts } = element;
    const open = openProof(canvas.proofs, frameId, facts.path);
    if (!open) return;
    try {
      const file = await keepCapture(
        projectId,
        shotOf(frameId),
        { kind: 'element', path: facts.path },
        `${facts.component ?? facts.tag}-after`,
      );
      if (!(await edit('Capture after', [afterChange(open, file)]))) return;
      setProof(open.id);
      const body = proofTaskComment({ ...open, after: file }, frameOf(frameId), facts.component);
      if (open.task && body) onTaskComment(open.task, body);
    } catch (e) {
      notify.error('Couldn’t capture the after', e);
    }
  }, [canvas.proofs, edit, element, frameOf, onTaskComment, projectId, shotOf]);

  const askAbout = useCallback(
    async (ask: string) => {
      if (!element) return;
      const frame = frameOf(element.frameId);
      if (!frame) return;
      const { facts } = element;
      const file = await keepCapture(
        projectId,
        shotOf(frame.id),
        { kind: 'element', path: facts.path },
        facts.component ?? facts.tag,
      ).catch(() => null);
      queueAsk({
        projectId,
        folder: root,
        prompt: elementPrompt(frame, facts, ask, file),
        title: facts.component ?? frame.name,
      });
    },
    [element, frameOf, projectId, root, shotOf],
  );

  // The pins: what the live frames' agents track, else where the comments were made. The selected element is tracked
  // too, for its handles.
  const selectedPath = element?.facts.path;
  const selectedFrame = element?.frameId;
  const anchors = useMemo(() => {
    const out = new Map<string, { id: string; path: string }[]>();
    for (const f of page?.frames ?? []) {
      const list = trackedAnchors(canvas.comments, f.id);
      if (f.id === selectedFrame && selectedPath) list.push({ id: SELECTED, path: selectedPath });
      out.set(f.id, list.length ? list : NONE);
    }
    return out;
  }, [page, canvas.comments, selectedFrame, selectedPath]);
  const elementRect = element ? (tracked[element.frameId]?.[SELECTED] ?? element.facts.rect) : null;
  const pins: PinView[] = useMemo(
    () => (page ? commentPins(page, canvas.comments, tracked, scrolls) : []),
    [page, canvas.comments, tracked, scrolls],
  );

  /** Where the composer sits: at the element's top right, in the world. */
  const composerPoint = useMemo((): Point | null => {
    if (!composer) return null;
    const frame = frameOf(composer.frameId);
    if (!frame) return null;
    return (
      pinPoint(frame, anchorOf(composer.facts), composer.facts.rect, scrolls[frame.id] ?? { x: 0, y: 0 }) ?? {
        x: frame.x + frame.width,
        y: frame.y,
      }
    );
  }, [composer, frameOf, scrolls]);

  return {
    element,
    /** The selected element's box in its frame's viewport, as its page shows it now. */
    elementRect,
    setElement,
    clearElement,
    pickElement,
    startComment,
    onFrameMessage,
    anchorsOf: (frameId: string) => anchors.get(frameId) ?? NONE,
    pins,
    composer,
    composerPoint,
    sendComment,
    /** A comment is being written, or sent and not saved yet: a review sent now would leave it out. */
    commenting: composer !== null || posting > 0,
    cancelComment: () => setComposer(null),
    thread,
    setThread,
    comment,
    threadActions,
    proof,
    setProof,
    captureBefore,
    captureAfter,
    askAbout,
  };
}
