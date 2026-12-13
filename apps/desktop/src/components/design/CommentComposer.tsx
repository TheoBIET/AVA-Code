import type { Editor } from '@tiptap/react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { Point, Size } from '@/lib/design/geometry';
import { useMediaUrl } from '@/lib/design/media';

import { MarkdownEditor } from '../MarkdownEditor';
import { Button } from '../ui';

const MARGIN = 8;

/**
 * A glass card floating over the canvas beside a screen point (a pin): to its right, or its left when there is no room,
 * kept inside the canvas. Presses and wheels stay in it; Escape closes it.
 */
export function CanvasCard({
  at,
  viewport,
  label,
  onClose,
  children,
  width = 320,
}: {
  at: Point;
  viewport: Size;
  label: string;
  onClose: () => void;
  children: ReactNode;
  width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setHeight(el.offsetHeight);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const right = at.x + 16;
  const left = right + width + MARGIN <= viewport.width ? right : Math.max(MARGIN, at.x - 16 - width);
  const top = Math.max(MARGIN, Math.min(at.y - 12, viewport.height - height - MARGIN));
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      data-canvas-ui
      className="glass pointer-events-auto absolute z-30 flex animate-lift flex-col overflow-hidden rounded-glass text-[13px] glass-strong"
      style={{ left, top, width, maxHeight: viewport.height - 2 * MARGIN, visibility: height ? undefined : 'hidden' }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      {children}
    </div>
  );
}

/** A capture kept below the root, as a thumbnail on a quiet ground; a word while it is taken or when it failed. */
export function CaptureThumb({
  projectId,
  root,
  file,
  pending = false,
  error = null,
}: {
  projectId: string;
  root: string;
  file: string | null;
  pending?: boolean;
  error?: string | null;
}) {
  const url = useMediaUrl(projectId, root, file);
  let body: ReactNode;
  if (url) body = <img src={url} alt="Capture of the element" className="max-h-40 max-w-full object-contain" />;
  else if (pending || url === undefined) body = <span className="text-[12px] text-faint">Capturing the element…</span>;
  else body = <span className="text-[12px] text-faint">{error ? `No capture: ${error}` : 'No capture'}</span>;
  return <div className="grid min-h-12 place-items-center rounded-control bg-plate-2 p-2">{body}</div>;
}

/**
 * A new comment being written at its pin: the element's capture (taken as the composer opens), a `MarkdownEditor`,
 * and Send (⌘↵) once there is text.
 */
export function CommentComposer({
  projectId,
  root,
  at,
  viewport,
  what,
  capture,
  captureError,
  onSend,
  onCancel,
}: {
  projectId: string;
  root: string;
  at: Point;
  viewport: Size;
  /** The element: its component, else its tag. */
  what: string;
  /** The capture's file; undefined while it is taken. */
  capture: string | null | undefined;
  captureError: string | null;
  onSend: (body: string) => void;
  onCancel: () => void;
}) {
  const [body, setBody] = useState('');
  const editor = useRef<Editor | null>(null);
  // Typing starts at once: the composer opens on the click that made it.
  useEffect(() => {
    const timer = window.setTimeout(() => editor.current?.commands.focus(), 0);
    return () => window.clearTimeout(timer);
  }, []);
  const send = () => {
    if (body.trim()) onSend(body);
  };
  return (
    <CanvasCard at={at} viewport={viewport} label="New comment" onClose={onCancel}>
      <div className="flex flex-col gap-2 p-3">
        <p className="truncate text-[12px] text-muted">
          Comment on <span className="font-medium text-foreground">{what}</span>
        </p>
        <CaptureThumb
          projectId={projectId}
          root={root}
          file={capture ?? null}
          pending={capture === undefined}
          error={captureError}
        />
        <div className="min-h-16 rounded-control bg-panel px-2.5 py-1.5 shadow-[inset_0_0_0_1px_var(--color-border)] focus-within:shadow-[inset_0_0_0_1px_var(--color-accent)]">
          <MarkdownEditor
            label="Comment"
            placeholder="What should change?"
            value={body}
            onChange={setBody}
            onSubmit={send}
            editorRef={editor}
          />
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!body.trim()} onClick={send}>
            Comment
            <kbd className="font-sans text-[11px] opacity-70">⌘↵</kbd>
          </Button>
        </div>
      </div>
    </CanvasCard>
  );
}
