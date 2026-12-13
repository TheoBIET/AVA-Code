import { createPortal } from 'react-dom';

import type { CanvasInk } from '@/lib/design/canvasView';
import { type Camera, rectToScreen } from '@/lib/design/geometry';
import type { Section } from '@/lib/design/types';

import { RenameField } from './RenameField';

/**
 * A section: a surface of the app ("Checkout · 3 variants") holding its frames, drawn under them as a faint tinted
 * area with a hairline, its name above its top left corner in the canvas's screen-space layer (where a press selects
 * it), in the ink's text colour: it names what the frames under it are.
 */
export function SectionView({
  section,
  camera,
  overlay,
  ink,
  labelTop,
  renaming,
  onRename,
}: {
  section: Section;
  camera: Camera;
  overlay: HTMLElement | null;
  ink: CanvasInk;
  /** Where its name goes on screen: above the section, and above its frames' title rows when they rise past it. */
  labelTop: number;
  /** Its name is being renamed in place. */
  renaming: boolean;
  /** The rename field closed: its text, or null when cancelled. */
  onRename: (sectionId: string, value: string | null) => void;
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
          // Its name selects and drags it, a double-click renames it; a press on its body draws a marquee.
          renaming ? (
            <RenameField
              label="Section name"
              initial={section.name}
              className="pointer-events-auto absolute h-[18px] w-60 text-[12px] font-medium"
              style={{ left: r.x, top: labelTop - 1 }}
              onDone={(value) => onRename(section.id, value)}
            />
          ) : (
            <div
              data-select-id={section.locked ? undefined : section.id}
              data-rename-id={section.locked ? undefined : section.id}
              title={section.name}
              className="pointer-events-auto absolute truncate text-[12px] leading-4 font-medium"
              style={{ left: r.x + 2, top: labelTop, maxWidth: Math.max(r.width, 40), color: ink.text }}
            >
              {section.name}
            </div>
          ),
          overlay,
        )}
    </>
  );
}
