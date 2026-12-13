import { PictureInPictureIcon } from '@getnothing/icons';

import { bringBack, focusPopout } from '@/lib/popout';

import { Button } from './ui';

/**
 * In place of a terminal or chat shown in a pop-out window: says where it is, brings that window to the front, or
 * brings the pane back here (the window closes). One live pane, never two copies.
 */
export function PoppedOutNotice({ label, what }: { label: string; what: string }) {
  return (
    <div className="absolute inset-0 z-20 grid place-items-center bg-panel">
      <div className="flex max-w-xs flex-col items-center gap-3 text-center">
        <span className="grid size-10 place-items-center rounded-plate bg-plate-2 text-muted">
          <PictureInPictureIcon className="size-5" />
        </span>
        <div className="flex flex-col gap-1">
          <p className="font-medium">Opened in another window</p>
          <p className="text-muted">The {what} keeps running there; bring it back to show it here again.</p>
        </div>
        <div className="flex gap-2">
          <Button onClick={() => focusPopout(label)}>Show window</Button>
          <Button variant="primary" onClick={() => bringBack(label)}>
            Bring back
          </Button>
        </div>
      </div>
    </div>
  );
}
