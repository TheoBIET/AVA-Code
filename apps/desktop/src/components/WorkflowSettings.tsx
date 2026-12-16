import {
  ArrowCounterClockwiseIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  EyeIcon,
  EyeSlashIcon,
  PlusIcon,
  TrashIcon,
} from '@getnothing/icons';
import { type MouseEvent, useState } from 'react';

import { type ColumnCategory, type Project, type WorkflowColumn, api } from '@/lib/api';
import { optimistic } from '@/lib/optimistic';
import { CATEGORIES, DEFAULT_WORKFLOW, columnsOf, wipLimit } from '@/lib/tasks';
import { added, saveWorkflow, shifted, withColumn } from '@/lib/workflow';

import { useOverlay } from './Overlay';
import { Card, FieldSelect, Section } from './SettingsParts';
import { COLUMN_COLOURS, ColumnIcon } from './StatusIcon';
import { Button, IconButton, Input } from './ui';

/**
 * The project's board columns, in order: each one's name, colour, kind (what Home, the inbox, claims and CI read it
 * as) and WIP limit; moved up or down, hidden, deleted (its tasks go to a column picked), or a new one. The eight
 * default columns until the project changes them; a shared board's go to the team.
 */
export function WorkflowSettings({ project }: { project: Project }) {
  const { openMenu, confirm } = useOverlay();
  const columns = columnsOf(project);
  const own = Boolean(project.workflow?.length);
  const count = (id: string) => project.tasks.filter((t) => t.status === id).length;
  const save = (next: WorkflowColumn[] | null, moves: Record<string, string> = {}) =>
    next && void saveWorkflow(project, next, moves);

  function colourMenu(event: MouseEvent, column: WorkflowColumn) {
    openMenu(event, [
      {
        label: 'Its kind’s',
        checked: !column.colour,
        onSelect: () => save(withColumn(project, column.id, { colour: null })),
      },
      ...COLUMN_COLOURS.map((c) => ({
        label: c.label,
        mark: <span aria-hidden="true" className={`size-2.5 rounded-full bg-current ${c.className}`} />,
        checked: column.colour === c.id,
        onSelect: () => save(withColumn(project, column.id, { colour: c.id })),
      })),
    ]);
  }

  function deleteMenu(event: MouseEvent, column: WorkflowColumn) {
    const others = columns.filter((c) => c.id !== column.id);
    const n = count(column.id);
    if (n === 0) {
      openMenu(event, [{ label: `Delete ${column.name}`, danger: true, onSelect: () => save(others) }]);
      return;
    }
    const tasks = `${n} task${n === 1 ? '' : 's'}`;
    openMenu(
      event,
      others.map((c) => ({
        label: `Move its ${tasks} to ${c.name}`,
        onSelect: async () => {
          const ok = await confirm({
            title: `Delete ${column.name}?`,
            body: `Its ${tasks} move to ${c.name}.`,
            confirmLabel: 'Delete the column',
            danger: true,
          });
          if (ok) save(others, { [column.id]: c.id });
        },
      })),
    );
  }

  function setLimit(column: WorkflowColumn, limit: number | null) {
    const raw = project.settings?.['board.wipLimits'];
    const limits: Record<string, unknown> = raw && typeof raw === 'object' ? { ...raw } : {};
    if (limit === null) delete limits[column.id];
    else limits[column.id] = limit;
    void optimistic({
      call: () => api.setProjectSetting(project.id, 'board.wipLimits', Object.keys(limits).length ? limits : null),
      error: 'Couldn’t set the WIP limit',
    });
  }

  async function reset() {
    const moved = columns
      .filter((c) => !DEFAULT_WORKFLOW.some((d) => d.id === c.id))
      .reduce((n, c) => n + count(c.id), 0);
    const ok = await confirm({
      title: 'Back to the default columns?',
      body: moved
        ? `${moved} task${moved === 1 ? '' : 's'} in columns of your own move to the first default column of the same kind.`
        : 'Backlog, Draft, Todo, In progress, In testing, In review, Waiting for merge and Done, as AVA has them.',
      confirmLabel: 'Use the default columns',
    });
    if (ok) save(DEFAULT_WORKFLOW);
  }

  return (
    <Section
      wide
      title="Board columns"
      detail={
        <>
          The board’s columns, in order. Each has a kind, which is what Home, the inbox, agents’ claims and CI read:
          work starts in the first <em>started</em> column, and goes for review to the first <em>review</em> one.
          {project.shared ? ' The team’s boards change too.' : ''}
        </>
      }
      action={
        own ? (
          <Button variant="ghost" onClick={() => void reset()}>
            <ArrowCounterClockwiseIcon /> Default columns
          </Button>
        ) : undefined
      }
    >
      <Card>
        {columns.map((column) => (
          <ColumnRow
            key={column.id}
            project={project}
            column={column}
            tasks={count(column.id)}
            onColour={(e) => colourMenu(e, column)}
            onRename={(name) => save(withColumn(project, column.id, { name }))}
            onCategory={(category) => save(withColumn(project, column.id, { category }))}
            onLimit={(limit) => setLimit(column, limit)}
            onUp={() => save(shifted(project, column.id, -1, false))}
            onDown={() => save(shifted(project, column.id, 1, false))}
            onHidden={(hidden) => save(withColumn(project, column.id, { hidden }))}
            onDelete={(e) => deleteMenu(e, column)}
          />
        ))}
        <div className="flex min-h-row-setting items-center py-2.5">
          <Button variant="ghost" onClick={() => save(added(project, null).columns)}>
            <PlusIcon /> Add a column
          </Button>
        </div>
      </Card>
    </Section>
  );
}

function ColumnRow({
  project,
  column,
  tasks,
  onColour,
  onRename,
  onCategory,
  onLimit,
  onUp,
  onDown,
  onHidden,
  onDelete,
}: {
  project: Project;
  column: WorkflowColumn;
  /** How many tasks are in it, archived ones and sub-tasks too. */
  tasks: number;
  onColour: (event: MouseEvent) => void;
  onRename: (name: string) => void;
  onCategory: (category: ColumnCategory) => void;
  onLimit: (limit: number | null) => void;
  onUp: () => void;
  onDown: () => void;
  onHidden: (hidden: boolean) => void;
  onDelete: (event: MouseEvent) => void;
}) {
  const [name, setName] = useState(column.name);
  // A new name from elsewhere (the board's header, a teammate) shows, unless one is being typed.
  const [seen, setSeen] = useState(column.name);
  if (seen !== column.name) {
    setSeen(column.name);
    setName(column.name);
  }
  const limit = wipLimit(project, column.id);
  const commit = () => {
    const next = name.trim();
    if (next && next !== column.name) onRename(next);
    else setName(column.name);
  };
  return (
    <div
      data-setting={column.name}
      className={`flex min-h-row-setting items-center gap-2 border-b border-border py-2 ${column.hidden ? 'opacity-60' : ''}`}
    >
      <IconButton label={`Colour of ${column.name}`} size="sm" onClick={onColour}>
        <ColumnIcon project={project} status={column.id} className="size-4" />
      </IconButton>
      <Input
        aria-label={`Name of ${column.name}`}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') setName(column.name);
        }}
        className="h-7 w-56"
      />
      <span className="num w-16 shrink-0 text-xs text-faint" title="Its tasks, archived ones too">
        {tasks} task{tasks === 1 ? '' : 's'}
      </span>
      <span className="flex-1" />
      <FieldSelect
        aria-label={`Kind of ${column.name}`}
        value={column.category}
        onChange={(e) => {
          const category = CATEGORIES.find((c) => c.id === e.target.value)?.id;
          if (category) onCategory(category);
        }}
      >
        {CATEGORIES.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </FieldSelect>
      <FieldSelect
        aria-label={`WIP limit of ${column.name}`}
        value={limit ?? ''}
        onChange={(e) => onLimit(e.target.value ? Number(e.target.value) : null)}
      >
        <option value="">No limit</option>
        {Array.from({ length: 10 }, (_, i) => (
          <option key={i + 1} value={i + 1}>
            {i + 1} at most
          </option>
        ))}
      </FieldSelect>
      <IconButton
        label={`Move ${column.name} up`}
        size="sm"
        disabled={!shifted(project, column.id, -1, false)}
        onClick={onUp}
      >
        <ArrowUpIcon />
      </IconButton>
      <IconButton
        label={`Move ${column.name} down`}
        size="sm"
        disabled={!shifted(project, column.id, 1, false)}
        onClick={onDown}
      >
        <ArrowDownIcon />
      </IconButton>
      <IconButton
        label={column.hidden ? `Show ${column.name} on the board` : `Hide ${column.name} from the board`}
        size="sm"
        onClick={() => onHidden(!column.hidden)}
      >
        {column.hidden ? <EyeSlashIcon /> : <EyeIcon />}
      </IconButton>
      <IconButton label={`Delete ${column.name}`} size="sm" onClick={onDelete}>
        <TrashIcon />
      </IconButton>
    </div>
  );
}
