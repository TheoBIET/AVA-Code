import { useRef, useState } from 'react';

import { type Camera, rectToScreen } from '@/lib/design/geometry';
import type { FrameRect } from '@/lib/design/protocol';
import { draggedSize, type ResizeTarget } from '@/lib/design/resizing';
import type { Frame } from '@/lib/design/types';

type Edge = 'right' | 'bottom' | 'corner';
type Drag = { edge: Edge; x: number; y: number; width: number; height: number };

/**
 * The handles of the selected element of a page, at its right edge, its bottom and its corner: dragged, the element
 * takes that size in the page at once, written in its code on release (`ResizeTarget`). Escape puts it back.
 */
export function ElementHandles({
  frame,
  rect,
  camera,
  target,
}: {
  frame: Frame;
  /** The element's box, relative to the frame's viewport. */
  rect: FrameRect;
  camera: Camera;
  target: ResizeTarget;
}) {
  const drag = useRef<Drag | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const r = rectToScreen({ x: frame.x + rect.x, y: frame.y + rect.y, width: rect.width, height: rect.height }, camera);
  const shown = size ?? rect;
  const box = size ? { ...r, width: size.width * camera.zoom, height: size.height * camera.zoom } : r;

  const sizeAt = (d: Drag, x: number, y: number) => ({
    width: d.edge === 'bottom' ? Math.round(d.width) : draggedSize(d.width, x - d.x, camera.zoom),
    height: d.edge === 'right' ? Math.round(d.height) : draggedSize(d.height, y - d.y, camera.zoom),
  });
  const styleOf = (d: Drag, s: { width: number; height: number }) => ({
    ...(d.edge === 'bottom' ? {} : { width: `${s.width}px` }),
    ...(d.edge === 'right' ? {} : { height: `${s.height}px` }),
  });
  const stop = () => {
    drag.current = null;
    setSize(null);
  };

  const handle = (edge: Edge, style: React.CSSProperties, cursor: string, label: string) => (
    <div
      role="slider"
      aria-label={label}
      aria-valuenow={Math.round(edge === 'bottom' ? shown.height : shown.width)}
      tabIndex={-1}
      data-canvas-ui
      className="pointer-events-auto absolute size-2 rounded-[2px] border border-accent bg-white"
      style={{ ...style, cursor }}
      onPointerDown={(e) => {
        e.stopPropagation();
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { edge, x: e.clientX, y: e.clientY, width: rect.width, height: rect.height };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const next = sizeAt(d, e.clientX, e.clientY);
        setSize(next);
        target.preview(styleOf(d, next));
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d) return;
        const next = sizeAt(d, e.clientX, e.clientY);
        stop();
        if (next.width === Math.round(d.width) && next.height === Math.round(d.height)) {
          target.preview(null);
          return;
        }
        target.resize({
          ...(d.edge === 'bottom' ? {} : { width: next.width }),
          ...(d.edge === 'right' ? {} : { height: next.height }),
        });
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !drag.current) return;
        e.stopPropagation();
        stop();
        target.preview(null);
      }}
      onLostPointerCapture={() => {
        if (!drag.current) return;
        stop();
        target.preview(null);
      }}
    />
  );

  return (
    <div
      className="pointer-events-none absolute"
      style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
    >
      {handle('right', { right: -4, top: '50%', marginTop: -4 }, 'ew-resize', 'Width')}
      {handle('bottom', { bottom: -4, left: '50%', marginLeft: -4 }, 'ns-resize', 'Height')}
      {handle('corner', { right: -4, bottom: -4 }, 'nwse-resize', 'Width and height')}
      {size && (
        <span className="num absolute top-full left-1/2 mt-1.5 -translate-x-1/2 rounded-[4px] bg-accent px-1.5 text-[11px] leading-[18px] whitespace-nowrap text-on-accent">
          {size.width} × {size.height}
        </span>
      )}
    </div>
  );
}
