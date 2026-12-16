import { commandShortcut } from '@/lib/commands';
import type { Rect } from '@/lib/placement';

import { MenuRow, MenuSeparator, Popover } from './Popover';

/** What the zoom menu and the zoom keys ask of the camera. */
export type ZoomAction = 'in' | 'out' | 'fit' | 'selection' | 'actual';

/** The zoom menu, opening upward from the toolbar's percentage. */
export function ZoomMenu({
  anchor,
  button,
  onZoom,
  onClose,
}: {
  anchor: Rect;
  button: HTMLElement | null;
  onZoom: (action: ZoomAction) => void;
  onClose: () => void;
}) {
  const pick = (action: ZoomAction) => {
    onClose();
    onZoom(action);
  };
  return (
    <Popover anchor={anchor} button={button} label="Zoom" onClose={onClose}>
      <MenuRow label="Zoom in" shortcut={commandShortcut('design.zoomIn')} onSelect={() => pick('in')} />
      <MenuRow label="Zoom out" shortcut={commandShortcut('design.zoomOut')} onSelect={() => pick('out')} />
      <MenuSeparator />
      <MenuRow label="Zoom to fit" shortcut={commandShortcut('design.zoomFit')} onSelect={() => pick('fit')} />
      <MenuRow
        label="Zoom to selection"
        shortcut={commandShortcut('design.zoomSelection')}
        onSelect={() => pick('selection')}
      />
      <MenuRow label="Zoom to 100%" shortcut={commandShortcut('design.zoomActual')} onSelect={() => pick('actual')} />
    </Popover>
  );
}
