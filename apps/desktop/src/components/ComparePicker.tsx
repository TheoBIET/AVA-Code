import { createPortal } from 'react-dom';

import type { Project } from '@/lib/api';
import { baseName } from '@/lib/format';

import { CommandPalette } from './CommandPalette';

const nothing = () => {};

/** "Compare the open file with…": the palette's files, to choose the other one. */
export function ComparePicker({
  project,
  file,
  onPick,
  onClose,
}: {
  project: Project;
  file: string;
  onPick: (other: string) => void;
  onClose: () => void;
}) {
  return createPortal(
    <CommandPalette
      mode="files"
      pick={`Compare ${baseName(file)} with…`}
      projects={[]}
      current={project}
      onOpenFile={(path) => path !== file && onPick(path)}
      onOpenProject={nothing}
      onOpenTask={nothing}
      onOpenView={nothing}
      onJoinShared={nothing}
      onOpenPull={nothing}
      onAddRepo={nothing}
      onClose={onClose}
    />,
    document.body,
  );
}
