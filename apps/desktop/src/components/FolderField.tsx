import { FolderIcon, PlusIcon } from '@getnothing/icons';
import { revealItemInDir } from '@tauri-apps/plugin-opener';

import type { Project } from '@/lib/api';
import { shortPath } from '@/lib/format';
import { FILE_MANAGER } from '@/lib/platform';
import type { ProjectActions } from '@/lib/useProjects';

import { useOverlay } from './Overlay';
import { Button } from './ui';

/** The project's folder on this Mac: found at launch when one clearly belongs to it, or chosen in Finder's picker. */
export function FolderField({ project, actions }: { project: Project; actions: ProjectActions }) {
  const { openMenu } = useOverlay();
  const { path } = project;

  if (!path) {
    return (
      <Button variant="ghost" className="-ml-2.5 self-start" onClick={() => void actions.pickProjectPath(project.id)}>
        <PlusIcon className="size-3.5" /> Choose folder
      </Button>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-1.5 text-muted">
      <FolderIcon className="size-3.5 shrink-0" />
      <button
        type="button"
        title={`${path}\nRight-click for more`}
        onClick={() => void revealItemInDir(path)}
        onContextMenu={(e) =>
          openMenu(e, [
            { label: `Show in ${FILE_MANAGER}`, onSelect: () => void revealItemInDir(path) },
            { label: 'Copy path', onSelect: () => void navigator.clipboard.writeText(path) },
            'separator',
            { label: 'Change folder…', onSelect: () => void actions.pickProjectPath(project.id) },
            { label: 'Forget folder', danger: true, onSelect: () => void actions.clearProjectPath(project.id) },
          ])
        }
        className="truncate font-mono text-xs hover:text-foreground hover:underline"
      >
        {shortPath(path)}
      </button>
    </div>
  );
}
