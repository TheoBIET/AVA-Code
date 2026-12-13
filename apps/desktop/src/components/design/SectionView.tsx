import { createPortal } from 'react-dom';

import type { CanvasInk } from '@/lib/design/canvasView';
import { type Camera, rectToScreen } from '@/lib/design/geometry';
import type { Section } from '@/lib/design/types';

/**
 * A section: a surface of the app ("Checkout · 3 variants") holding its frames, drawn under them as a faint tinted
 * area with a hairline, its name above its top left corner in the canvas's screen-space layer (where a press selects
 * it).
 */
export function SectionView({
  section,
  camera,
  overlay,
  ink,
  labelTop,
}: {
  section: Section;
  camera: Camera;
  overlay: HTMLElement | null;
  ink: CanvasInk;
  /** Where its name goes on screen: above the section, and above its frames' title rows when they rise past it. */
  labelTop: number;
}) {
  const r = rectToScreen(section, camera);
  return (
    <>
      <div
        data-section-id={section.id}
        className="absolute"
        style={{
          left: section.x,
          top: section.y,
          width: section.width,
          height: section.height,
          background: ink.fill,
          // A hairline at any zoom.
          boxShadow: `inset 0 0 0 ${1 / camera.zoom}px ${ink.line}`,
          borderRadius: 10 / camera.zoom,
        }}
      />
      {overlay &&
        createPortal(
          // Its name selects and drags it; a press on its body draws a marquee, as on the canvas.
          <div
            data-select-id={section.locked ? undefined : section.id}
            className="pointer-events-auto absolute truncate text-[12px] leading-4 font-medium"
            style={{ left: r.x + 2, top: labelTop, maxWidth: Math.max(r.width, 40), color: ink.muted }}
          >
            {section.name}
          </div>,
          overlay,
        )}
    </>
  );
}
