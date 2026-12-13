import { PenTool } from 'lucide-react';

import type { Project } from '@/lib/api';
import type { ProjectActions } from '@/lib/useProjects';

/** The view's message when there is no canvas to show. */
function Notice({ title }: { title: string }) {
  return (
    <div className="grid flex-1 place-items-center p-8">
      <div className="flex max-w-sm flex-col items-center gap-2 text-center">
        <PenTool className="size-6 text-faint" />
        <p className="font-medium">{title}</p>
      </div>
    </div>
  );
}

/** A project's design canvas; v2 is being built (Task 10), so for now it only says so. */
export function DesignView({ visible }: { project: Project; actions: ProjectActions; visible: boolean }) {
  return (
    <div
      data-command-scope="designView"
      className={`min-h-0 flex-1 flex-col gap-2 pr-2 pb-2 ${visible ? 'flex animate-enter' : 'hidden'}`}
    >
      <Notice title="The design canvas is being rebuilt." />
    </div>
  );
}
