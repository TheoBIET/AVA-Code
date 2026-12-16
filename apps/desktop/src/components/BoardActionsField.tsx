import { ArrowRightIcon, ChatCircleTextIcon, TagIcon, TagSimpleIcon, UserPlusIcon, XIcon } from '@getnothing/icons';

import type { BoardAction, Bot, Project } from '@/lib/api';
import type { IconComponent } from '@/lib/icons';
import { shownColumns } from '@/lib/tasks';
import { memberName, useBots } from '@/lib/workforce';

import { MarkdownEditor } from './MarkdownEditor';
import { Button, IconButton, Input } from './ui';

const FIELD =
  'h-8 rounded-control border border-border-strong bg-panel px-2 text-[13px] focus:border-accent focus:outline-none';

type Kind = BoardAction['kind'];

const KINDS: { kind: Kind; label: string; icon: IconComponent }[] = [
  { kind: 'move', label: 'Move to a column', icon: ArrowRightIcon },
  { kind: 'addTag', label: 'Add a tag', icon: TagIcon },
  { kind: 'removeTag', label: 'Remove a tag', icon: TagSimpleIcon },
  { kind: 'assign', label: 'Assign', icon: UserPlusIcon },
  { kind: 'comment', label: 'Comment', icon: ChatCircleTextIcon },
];

/** Who a rule can assign: you, the team's members, the people added to the project. */
export function assigneesOf(project: Project | null, bots: Bot[]): { id: string; name: string }[] {
  if (!project) return [{ id: 'you', name: 'You' }];
  return [
    { id: 'you', name: 'You' },
    ...(project.team?.members ?? []).map((m) => ({ id: m.id, name: memberName(project, bots, m.id) })),
    ...(project.team?.people ?? []).map((p) => ({ id: p.id, name: p.name })),
  ];
}

export function useAssignees(project: Project | null): { id: string; name: string }[] {
  const { bots } = useBots();
  return assigneesOf(project, bots ?? []);
}

/** How a rule's description names an assignee (`describeActions`): you, or their name. */
export const assigneeName =
  (project: Project | null, bots: Bot[]) =>
  (id: string): string =>
    id === 'you' ? 'you' : (assigneesOf(project, bots).find((p) => p.id === id)?.name ?? 'someone');

/** A new action of a kind, filled with what the board has. */
function fresh(kind: Kind, project: Project | null): BoardAction {
  switch (kind) {
    case 'move':
      return { kind, status: shownColumns(project)[0]?.id ?? 'todo' };
    case 'addTag':
    case 'removeTag':
      return { kind, tag: '' };
    case 'assign':
      return { kind, assignee: 'you' };
    case 'comment':
      return { kind, body: '' };
  }
}

/** Whether an action says all it needs to (automations.rs `check`). */
export const actionReady = (action: BoardAction) => {
  switch (action.kind) {
    case 'move':
      return true;
    case 'addTag':
    case 'removeTag':
      return action.tag.trim() !== '';
    case 'assign':
      return action.assignee.trim() !== '';
    case 'comment':
      return action.body.trim() !== '';
  }
};

/**
 * What an automation changes on its task's board, in order, before its run: move it to a column of the project's own
 * workflow, add or remove a tag, assign someone, comment (Markdown, with the placeholders).
 */
export function BoardActionsField({
  project,
  actions,
  onChange,
}: {
  project: Project | null;
  actions: BoardAction[];
  onChange: (actions: BoardAction[]) => void;
}) {
  const people = useAssignees(project);
  const set = (index: number, action: BoardAction) => onChange(actions.map((a, i) => (i === index ? action : a)));
  const remove = (index: number) => onChange(actions.filter((_, i) => i !== index));

  return (
    <div className="flex flex-col gap-2">
      {actions.length > 0 && (
        <ol className="flex flex-col gap-2">
          {actions.map((action, index) => {
            const meta = KINDS.find((k) => k.kind === action.kind);
            const Icon = meta?.icon ?? ArrowRightIcon;
            return (
              // oxlint-disable-next-line react/no-array-index-key -- actions have no id; their place is what they are
              <li key={index} className="flex items-start gap-2">
                <span
                  className="mt-1 grid size-6 shrink-0 place-items-center rounded-control bg-plate-2 text-muted"
                  title={meta?.label}
                >
                  <Icon className="size-3.5" />
                </span>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  {action.kind === 'move' && (
                    <select
                      aria-label="Column"
                      className={FIELD}
                      value={action.status}
                      onChange={(e) => set(index, { kind: 'move', status: e.target.value })}
                    >
                      {shownColumns(project, action.status).map((c) => (
                        <option key={c.id} value={c.id}>
                          Move to {c.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {(action.kind === 'addTag' || action.kind === 'removeTag') && (
                    <Input
                      aria-label={action.kind === 'addTag' ? 'Tag to add' : 'Tag to remove'}
                      placeholder={action.kind === 'addTag' ? 'Add the tag…' : 'Remove the tag…'}
                      className="w-56"
                      value={action.tag}
                      onChange={(e) => set(index, { kind: action.kind, tag: e.target.value })}
                    />
                  )}
                  {action.kind === 'assign' && (
                    <select
                      aria-label="Assign"
                      className={FIELD}
                      value={action.assignee}
                      onChange={(e) => set(index, { kind: 'assign', assignee: e.target.value })}
                    >
                      {people.map((p) => (
                        <option key={p.id} value={p.id}>
                          Assign {p.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {action.kind === 'comment' && (
                    <div className="min-h-16 w-full rounded-control px-3 py-2 shadow-[inset_0_0_0_1px_var(--color-border-strong)]">
                      <MarkdownEditor
                        label="Comment"
                        placeholder="Merged in {{forge.pullRequest}}: waiting for a tag."
                        value={action.body}
                        onChange={(body) => set(index, { kind: 'comment', body })}
                      />
                    </div>
                  )}
                </div>
                <IconButton label="Remove this change" size="sm" className="mt-1" onClick={() => remove(index)}>
                  <XIcon />
                </IconButton>
              </li>
            );
          })}
        </ol>
      )}
      <div className="flex flex-wrap gap-1.5">
        {KINDS.map(({ kind, label, icon: Icon }) => (
          <Button key={kind} variant="ghost" onClick={() => onChange([...actions, fresh(kind, project)])}>
            <Icon /> {label}
          </Button>
        ))}
      </div>
    </div>
  );
}
