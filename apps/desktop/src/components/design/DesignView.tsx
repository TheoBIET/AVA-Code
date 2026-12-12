import { PenTool } from 'lucide-react';

import type { Project } from '@/lib/api';

/**
 * A project's designs: a canvas an agent draws on and the user adjusts. For now only its place among the views; the
 * canvas comes in the next steps.
 */
export function DesignView({ visible }: { project: Project; visible: boolean }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" hidden={!visible}>
      <div className="grid flex-1 place-items-center p-8">
        <div className="flex max-w-sm flex-col items-center gap-2 text-center">
          <PenTool className="size-6 text-faint" />
          <p className="font-medium">No design yet</p>
          <p className="text-[13px] text-muted">
            Designs an agent draws for this project will show here, ready to adjust and hand back to the code.
          </p>
        </div>
      </div>
    </div>
  );
}
