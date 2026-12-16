import { StatusIcon, statusColor } from '@ava/ui/StatusIcon.tsx';

import type { Project, TaskStatus } from '@/lib/api';
import { columnOf } from '@/lib/tasks';

export * from '@ava/ui/StatusIcon.tsx';

/** A column's icon on a project's board, drawn as its category and in its colour. */
export function ColumnIcon({
  project,
  status,
  className = '',
}: {
  project: Pick<Project, 'workflow'> | null | undefined;
  status: TaskStatus;
  className?: string;
}) {
  const column = columnOf(project, status);
  return (
    <StatusIcon
      status={status}
      category={column.category}
      className={`${statusColor(status, column.colour, column.category)} ${className}`}
    />
  );
}
