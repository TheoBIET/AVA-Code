import { type FormEvent, useState } from 'react';

import type { Project } from '@/lib/api';
import type { ProjectActions } from '@/lib/useProjects';

import { Button, Input } from './ui';

const HINT = 'Only the name shown in AVA changes: its folder, repository and services stay as they are.';

/**
 * The project's display name as a field: Enter saves, Escape cancels. Optimistic: the new name shows everywhere at
 * once, and the old one comes back with a toast if saving fails.
 */
export function ProjectNameEditor({
  project,
  actions,
  onDone,
  className = '',
}: {
  project: Project;
  actions: ProjectActions;
  onDone: () => void;
  className?: string;
}) {
  const [name, setName] = useState(project.name);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim() && name.trim() !== project.name) {
      void actions.updateProject(project.id, name, project.description);
    }
    onDone();
  }

  return (
    <form
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onDone();
      }}
      className={`flex flex-col gap-1.5 ${className}`}
    >
      <div className="flex gap-2">
        <Input
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- renaming starts by typing
          autoFocus
          aria-label="Project name"
          aria-describedby={`${project.id}-name-hint`}
          className="h-8 flex-1 text-[17px]! font-semibold"
          value={name}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setName(e.target.value)}
        />
        <Button variant="ghost" className="h-8" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" className="h-8" disabled={name.trim() === ''}>
          Save
        </Button>
      </div>
      <p id={`${project.id}-name-hint`} className="text-xs text-faint">
        {HINT}
      </p>
    </form>
  );
}

/** Renaming from a view other than the overview: the same field, in a small dialog. */
export function RenameDialog({
  project,
  actions,
  onClose,
}: {
  project: Project;
  actions: ProjectActions;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[60] grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${project.id}-rename-title`}
        className="glass relative flex w-full max-w-md animate-sheet flex-col gap-3 rounded-sheet p-5 glass-strong"
      >
        <h2 id={`${project.id}-rename-title`} className="text-[15px] font-semibold">
          Rename {project.name}
        </h2>
        <ProjectNameEditor project={project} actions={actions} onDone={onClose} />
      </div>
    </div>
  );
}
