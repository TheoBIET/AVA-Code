import type { PinView } from '@/lib/design/comments';
import { type Camera, worldToScreen } from '@/lib/design/geometry';

/** The size of a pin, in screen pixels. */
export const PIN = 22;

const near = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;

/** Where a pin's card opens: beside the pin, in the canvas's pixels. */
export const pinScreen = (pin: PinView, camera: Camera) => worldToScreen(pin.point, camera);

/**
 * The comments' pins on the canvas, at a constant size: numbered, accent while open, faint once resolved, a dashed ring
 * when the element is gone. A pin sits on its element's top right corner; a click opens its thread.
 */
export function CommentPins({
  pins,
  camera,
  open,
  onOpen,
}: {
  pins: PinView[];
  camera: Camera;
  /** The pin whose thread is open. */
  open: string | null;
  onOpen: (id: string) => void;
}) {
  return (
    <div data-canvas-ui className="absolute inset-0 z-[6]">
      {pins.map((pin, i) => {
        const at = pinScreen(pin, camera);
        // Pins of one element stand side by side rather than on top of each other.
        const before = pins.slice(0, i).filter((p) => p.frame === pin.frame && near(p.point, pin.point)).length;
        at.x += before * (PIN + 2);
        const current = pin.id === open;
        let tone = 'bg-accent text-on-accent shadow-[0_2px_6px_rgb(0_0_0/0.25)]';
        if (pin.resolved) tone = 'bg-panel text-faint shadow-[inset_0_0_0_1px_var(--color-border-strong)]';
        const ring = current ? 'outline-2 outline-offset-2 outline-accent' : '';
        const gone = pin.gone ? 'outline-dashed outline-1 outline-offset-2 outline-warning' : '';
        return (
          <button
            key={pin.id}
            type="button"
            aria-label={`Comment ${pin.number}${pin.resolved ? ', resolved' : ''}${pin.gone ? ', its element is gone' : ''}`}
            aria-expanded={current}
            className={`pointer-events-auto absolute grid press place-items-center rounded-full rounded-bl-[4px] text-[11px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${tone} ${ring || gone}`}
            style={{ left: at.x, top: at.y - PIN, width: PIN, height: PIN }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onOpen(pin.id)}
          >
            {pin.number}
          </button>
        );
      })}
    </div>
  );
}
