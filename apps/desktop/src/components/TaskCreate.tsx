import {
  ArrowElbowDownRightIcon,
  CaretRightIcon,
  CheckIcon,
  CubeIcon,
  TShirtIcon,
  UserPlusIcon,
  XIcon,
} from '@getnothing/icons';
import type { Editor } from '@tiptap/react';
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { MAX_TASK_DEPTH, type NewTask, type Project, type TaskSize, type TaskStatus } from '@/lib/api';
import { shortcutLabel } from '@/lib/commands';
import {
  PRIORITIES,
  SIZES,
  TASK_TYPES,
  ancestors,
  firstOf,
  isDone,
  keyOf,
  shownColumns,
  shownServices,
} from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';
import { useBots } from '@/lib/workforce';

import { AssigneeAvatar, assigneeItems, useEveryone } from './Assignees';
import { MarkdownEditor } from './MarkdownEditor';
import { useOverlay } from './Overlay';
import { PriorityIcon } from './PriorityIcon';
import { ColumnIcon } from './StatusIcon';
import { TagsField, tagsOf } from './TaskActivity';
import { Property, PropertySelect } from './TaskModal';
import { TaskTypeIcon } from './TaskTypeIcon';
import { Button, IconButton } from './ui';

const ANOTHER_KEY = 'ava.createAnother';

type Props = {
  project: Project;
  actions: ProjectActions;
  /** What it starts with: the status of the column or group it was opened from, and so on. */
  defaults: Omit<NewTask, 'title'>;
  onOpen: (id: string) => void;
  onClose: () => void;
};

/**
 * New task: the task's dialog, empty, opened at once. With "Create another" on (remembered), Create keeps it open for
 * the next one with the same status, type, priority, people, tags and parent.
 */
export function TaskCreate({ project, actions, defaults, onOpen, onClose }: Props) {
  const { openMenu } = useOverlay();
  useBots();
  const everyone = useEveryone(project);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<TaskStatus>(defaults.status ?? firstOf(project, 'todo'));
  const [type, setType] = useState(defaults.type ?? 'feature');
  const [priority, setPriority] = useState(defaults.priority ?? null);
  const [assignees, setAssignees] = useState<string[]>(defaults.assignees ?? []);
  const [size, setSize] = useState<TaskSize | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [serviceId, setServiceId] = useState<string | null>(defaults.serviceId ?? null);
  const [parentId, setParentId] = useState<string | null>(defaults.parentId ?? null);
  const [another, setAnother] = useState(() => localStorage.getItem(ANOTHER_KEY) === '1');
  // The task made last, found again by its number so its key stays right when the backend answers.
  const [created, setCreated] = useState<{ title: string; after: number } | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<Editor | null>(null);

  const parent = project.tasks.find((t) => t.id === parentId) ?? null;
  const lastNumber = Math.max(0, ...project.tasks.map((t) => t.number ?? 0));
  const made = created
    ? project.tasks.filter((t) => t.title === created.title && (t.number ?? 0) > created.after).at(-1)
    : undefined;
  const shownService = project.services.find((s) => s.id === serviceId);

  // Create with no title: the field says so until something is typed.
  const [error, setError] = useState(false);

  function create() {
    const name = title.trim();
    if (!name) {
      setError(true);
      titleRef.current?.focus();
      return;
    }
    // At once, like the rest: the board shows the task, and a failure says so in a toast.
    void actions.createTask(project.id, {
      title: name,
      status,
      type,
      ...(priority ? { priority } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(assignees.length ? { assignees } : {}),
      ...(tags.length ? { tags } : {}),
      ...(size ? { size } : {}),
      ...(serviceId ? { serviceId } : {}),
      ...(parentId ? { parentId } : {}),
      ...(defaults.version ? { version: defaults.version } : {}),
      // A property's group starts its tasks with its option.
      ...(defaults.properties ? { properties: defaults.properties } : {}),
      // A board filtered to a sprint plans its new tasks into it.
      ...(defaults.sprintId ? { sprintId: defaults.sprintId } : {}),
    });
    if (!another) return onClose();
    setCreated({ title: name, after: lastNumber });
    setTitle('');
    setDescription('');
    titleRef.current?.focus();
  }

  function pickParent(event: React.MouseEvent) {
    const candidates = project.tasks.filter(
      (t) => !t.archived && !isDone(project, t.status) && ancestors(project.tasks, t).length < MAX_TASK_DEPTH,
    );
    openMenu(event, [
      ...candidates.map((t) => ({
        label: `${keyOf(project, t)} ${t.title}`.trim(),
        checked: t.id === parentId,
        onSelect: () => setParentId(t.id),
      })),
      ...(parentId ? ['separator' as const, { label: 'No parent', onSelect: () => setParentId(null) }] : []),
    ]);
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 grid animate-fade place-items-center bg-black/25 p-[max(24px,4vh)_max(24px,5vw)] backdrop-blur-[6px] dark:bg-black/45"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => {
        // An open menu takes the Escape first.
        if (e.key === 'Escape') {
          if (!e.defaultPrevented && !document.querySelector('[role="menu"]')) onClose();
        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          create();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="New task"
        className="glass relative flex h-[min(640px,100%)] w-full max-w-[920px] animate-sheet flex-col overflow-hidden rounded-sheet p-2"
      >
        <header className="flex h-10 shrink-0 items-center gap-1 pr-0.5 pl-3">
          <nav aria-label="Where" className="flex min-w-0 flex-1 items-center gap-1 text-[13px] text-muted">
            <span className="shrink-0">{project.name}</span>
            <CaretRightIcon className="size-3.5 shrink-0 text-faint" />
            <span className="truncate font-medium text-foreground">New task</span>
          </nav>
          <IconButton label="Close" onClick={onClose}>
            <XIcon className="size-4" />
          </IconButton>
        </header>

        <div className="flex min-h-0 flex-1 gap-2">
          <main className="flex min-w-0 flex-1 flex-col gap-5 overflow-y-auto rounded-plate bg-panel px-10 py-8 shadow-[inset_0_0_0_1px_var(--color-border)]">
            <input
              ref={titleRef}
              autoFocus
              aria-label="Task title"
              aria-invalid={error}
              placeholder="Task title"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setError(false);
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                editorRef.current?.commands.focus();
              }}
              className="w-full bg-transparent text-2xl font-semibold tracking-[-0.015em] outline-none placeholder:text-faint aria-invalid:placeholder:text-danger"
            />
            <MarkdownEditor
              label="Task description"
              placeholder="Add a description…"
              value={description}
              onChange={setDescription}
              onSubmit={create}
              editorRef={editorRef}
            />
          </main>

          <aside aria-label="Properties" className="flex w-64 shrink-0 flex-col gap-1 overflow-y-auto px-1.5 py-2">
            <h3 className="px-2 pb-1 text-xs font-medium text-muted">Properties</h3>
            <Property label="Status">
              <ColumnIcon project={project} status={status} />
              <PropertySelect
                label="Status"
                value={status}
                onChange={(v) => setStatus(shownColumns(project, status).find((s) => s.id === v)?.id ?? status)}
              >
                {shownColumns(project, status).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </PropertySelect>
            </Property>
            <Property label="Type">
              <TaskTypeIcon type={type} />
              <PropertySelect
                label="Type"
                value={type}
                onChange={(v) => setType(TASK_TYPES.find((t) => t.id === v)?.id ?? type)}
              >
                {TASK_TYPES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </PropertySelect>
            </Property>
            <Property label="Assignees">
              <UserPlusIcon className="size-3.5 shrink-0 text-muted" />
              <button
                type="button"
                aria-label="Assignees"
                onClick={(e) =>
                  openMenu(
                    e,
                    assigneeItems({
                      everyone,
                      committers: [],
                      isOn: (id) => assignees.includes(id),
                      onToggle: (id) =>
                        setAssignees((list) => (list.includes(id) ? list.filter((a) => a !== id) : [...list, id])),
                    }),
                  )
                }
                className={`flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 text-left text-[13px] outline-none hover:bg-hover focus-visible:bg-hover ${assignees.length ? '' : 'text-muted'}`}
              >
                {assignees.length === 0 && 'Unassigned'}
                {assignees.map((id) => {
                  const who = everyone.find((a) => a.id === id);
                  return who ? (
                    <span key={id} className="flex min-w-0 items-center gap-1.5">
                      <AssigneeAvatar assignee={who} size={18} />
                      {assignees.length === 1 && <span className="truncate">{who.name}</span>}
                    </span>
                  ) : null;
                })}
              </button>
            </Property>
            <Property label="Priority">
              <PriorityIcon priority={priority} className="text-muted" />
              <PropertySelect
                label="Priority"
                value={priority ?? ''}
                empty={!priority}
                onChange={(v) => setPriority(PRIORITIES.find((p) => p.id === v)?.id ?? null)}
              >
                <option value="">No priority</option>
                {PRIORITIES.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </PropertySelect>
            </Property>
            <Property label="Size">
              <TShirtIcon className="size-3.5 shrink-0 text-muted" />
              <PropertySelect
                label="Size"
                value={size ?? ''}
                empty={!size}
                onChange={(v) => setSize(SIZES.find((z) => z.id === v)?.id ?? null)}
              >
                <option value="">No size</option>
                {SIZES.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.label} · {z.hint}
                  </option>
                ))}
              </PropertySelect>
            </Property>
            <Property label="Parent">
              <ArrowElbowDownRightIcon className="size-3.5 shrink-0 text-muted" />
              <button
                type="button"
                aria-label="Parent task"
                onClick={pickParent}
                className={`flex h-7 min-w-0 flex-1 items-center truncate rounded px-1.5 text-left text-[13px] outline-none hover:bg-hover focus-visible:bg-hover ${parent ? 'text-foreground' : 'text-muted'}`}
              >
                <span className="truncate">{parent ? `${keyOf(project, parent)} ${parent.title}` : 'No parent'}</span>
              </button>
            </Property>
            <Property label="Tags">
              <TagsField tags={tags} known={tagsOf(project.tasks)} onSave={setTags} />
            </Property>
            <Property label="Service">
              <CubeIcon className="size-3.5 shrink-0 text-muted" />
              <button
                type="button"
                aria-label="Service"
                onClick={(e) =>
                  openMenu(e, [
                    ...shownServices(project.services).map((s) => ({
                      label: s.name,
                      checked: s.id === serviceId,
                      onSelect: () => setServiceId(s.id),
                    })),
                    ...(serviceId
                      ? ['separator' as const, { label: 'No service', onSelect: () => setServiceId(null) }]
                      : []),
                  ])
                }
                className={`flex h-7 min-w-0 flex-1 items-center truncate rounded px-1.5 text-left text-[13px] outline-none hover:bg-hover focus-visible:bg-hover ${shownService ? 'text-foreground' : 'text-muted'}`}
              >
                <span className="truncate">{shownService?.name ?? (parent ? 'Its parent’s' : 'No service')}</span>
              </button>
            </Property>
          </aside>
        </div>

        <footer className="flex h-12 shrink-0 items-center gap-3 pr-1 pl-3">
          <label className="flex cursor-default items-center gap-2 text-[13px] text-muted select-none">
            <input
              type="checkbox"
              checked={another}
              onChange={(e) => {
                setAnother(e.target.checked);
                localStorage.setItem(ANOTHER_KEY, e.target.checked ? '1' : '0');
              }}
              className="size-3.5 accent-accent"
            />
            Create another
          </label>
          <span role="status" aria-live="polite" className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
            {made && (
              <>
                <CheckIcon className="size-3.5 shrink-0 text-success" />
                <span className="shrink-0 text-muted">Created</span>
                <button
                  type="button"
                  onClick={() => {
                    onOpen(made.id);
                    onClose();
                  }}
                  className="min-w-0 truncate font-mono text-xs text-accent hover:underline"
                  title={made.title}
                >
                  {keyOf(project, made) || made.title}
                </button>
              </>
            )}
          </span>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={create} disabled={title.trim() === ''}>
            Create
            <kbd className="font-sans text-[11px] opacity-70">{shortcutLabel('mod+enter')}</kbd>
          </Button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
