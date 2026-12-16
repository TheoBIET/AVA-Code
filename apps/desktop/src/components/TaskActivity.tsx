import { RobotIcon, TrashIcon, XIcon } from '@getnothing/icons';
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { useState } from 'react';

import type { Project, Task, TaskActivity as Activity, TaskActor, TaskComment } from '@/lib/api';
import { formatAgo } from '@/lib/format';
import { keyLabel } from '@/lib/platform';
import { pullNoun } from '@/lib/pulls';
import { agentName, useReadOnly, useSharedContext } from '@/lib/shared';
import { PRIORITIES, TASK_TYPES, formatDuration, statusLabel as columnName } from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';

import { useAssigneeOf } from './Assignees';
import { LoginAvatar } from './LoginAvatar';
import { MarkdownEditor } from './MarkdownEditor';
import { Button, IconButton } from './ui';

/** A tag's dot: the same colour for the same tag everywhere, from the theme's tokens. */
const TAG_DOTS = [
  'bg-accent',
  'bg-success',
  'bg-warning',
  'bg-danger',
  'bg-series-claude',
  'bg-series-codex',
  'bg-muted',
];

export function tagDot(tag: string): string {
  let hash = 0;
  for (const char of tag.toLowerCase()) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) | 0;
  return TAG_DOTS[Math.abs(hash) % TAG_DOTS.length] ?? 'bg-muted';
}

/** A tag as Linear shows a label: a coloured dot and its name, on a quiet outline. */
export function TagChip({ tag, onRemove }: { tag: string; onRemove?: () => void }) {
  return (
    <span className="inline-flex h-5 max-w-full items-center gap-1.5 rounded-full border border-border pr-2 pl-1.5 text-[11.5px] text-muted">
      <span className={`size-1.5 shrink-0 rounded-full ${tagDot(tag)}`} aria-hidden />
      <span className="truncate">{tag}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove the tag ${tag}`}
          onClick={onRemove}
          className="-mr-1 grid size-3.5 place-items-center rounded-full text-faint hover:text-foreground"
        >
          <XIcon className="size-3" />
        </button>
      )}
    </span>
  );
}

/** The tags of a task, with a field to add one: Enter or a comma adds, the project's other tags are offered. */
export function TagsField({
  tags,
  known,
  onSave,
}: {
  tags: string[];
  known: string[];
  onSave: (tags: string[]) => void;
}) {
  const [draft, setDraft] = useState('');
  const add = (value: string) => {
    const tag = value.trim().replace(/^#/, '').trim();
    setDraft('');
    if (!tag || tags.some((t) => t.toLowerCase() === tag.toLowerCase())) return;
    onSave([...tags, tag]);
  };
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 px-1">
      {tags.map((tag) => (
        <TagChip key={tag} tag={tag} onRemove={() => onSave(tags.filter((t) => t !== tag))} />
      ))}
      <input
        aria-label="Add a tag"
        list="ava-task-tags"
        value={draft}
        placeholder={tags.length ? 'Add…' : 'No tags'}
        onChange={(e) => {
          const value = e.target.value;
          if (value.endsWith(',')) add(value.slice(0, -1));
          else setDraft(value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') add(draft);
          if (e.key === 'Backspace' && !draft && tags.length) onSave(tags.slice(0, -1));
        }}
        onBlur={() => draft && add(draft)}
        className="h-7 min-w-16 flex-1 rounded bg-transparent px-1 text-[13px] outline-none placeholder:text-muted hover:bg-hover focus:bg-hover"
      />
      <datalist id="ava-task-tags">
        {known
          .filter((k) => !tags.includes(k))
          .map((k) => (
            <option key={k} value={k} />
          ))}
      </datalist>
    </div>
  );
}

/** Every tag the project's tasks use, most used first. */
export function tagsOf(tasks: Task[]): string[] {
  const counts = new Map<string, number>();
  for (const tag of tasks.flatMap((t) => t.tags ?? [])) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
}

/**
 * Who did it: `you` and `agent` here, `agent/claude` for an agent AVA started; on a shared board the GitHub login,
 * `theo`, or `theo/claude` for that person's agent.
 */
function actorParts(actor: TaskActor): { login: string | null; agent: string | null } {
  if (actor === 'you') return { login: null, agent: null };
  if (actor === 'agent') return { login: null, agent: 'agent' };
  const [first = '', second] = actor.split('/');
  if (first === 'agent') return { login: null, agent: second ?? 'agent' };
  return { login: first, agent: second ?? null };
}

export const actorName = (actor: TaskActor) => {
  const { login, agent } = actorParts(actor);
  if (!login && !agent) return 'You';
  const name = agent && agent !== 'agent' ? agentName(agent) : null;
  if (!login) return name ?? 'An agent';
  if (agent) return `${name ?? 'Agent'} · ${login}`;
  return login;
};

const priorityLabel = (id?: string | null) => PRIORITIES.find((p) => p.id === id)?.label ?? id ?? '';

/** What an entry of the log says, after its actor's name; `name` says who an assignee id is. */
export function sentence(
  { action, from, to }: Activity,
  name: (id: string) => string = () => 'someone',
  project?: Pick<Project, 'workflow'>,
): string {
  const statusLabel = (id?: string | null) => (id ? columnName(project, id) : '');
  const set = (what: string, value: string) => (to ? `set ${what} to ${value}` : `removed ${what}`);
  switch (action) {
    case 'created':
      return 'created the task';
    case 'status':
      return `moved it from ${statusLabel(from)} to ${statusLabel(to)}`;
    case 'priority':
      return set('the priority', priorityLabel(to));
    case 'title':
      return `renamed it “${to ?? ''}”`;
    case 'version':
      return set('the version', to ?? '');
    case 'due':
      return set('the due date', to ? new Date(`${to}T00:00`).toLocaleDateString() : '');
    case 'pullRequest':
      return to ? `linked a ${pullNoun(to)}` : `unlinked the ${from ? pullNoun(from) : 'pull request'}`;
    case 'issue':
      return to ? 'linked an issue' : 'unlinked the issue';
    case 'tags':
      return set('the tags', to ?? '');
    case 'blockedBy':
      return to ? `made it wait on ${to}` : 'removed what it waited on';
    case 'estimate':
      return to ? `set the estimate to ${to} pts` : 'removed the estimate';
    case 'timeEstimate':
      return set('the estimate', to ? formatDuration(Number(to)) : '');
    case 'size':
      return set('the size', to ?? '');
    case 'type':
      return set('the type', TASK_TYPES.find((t) => t.id === to)?.label ?? to ?? '');
    case 'assignees': {
      const before = new Set(from?.split(',').filter(Boolean));
      const after = new Set(to?.split(',').filter(Boolean));
      const added = [...after].filter((id) => !before.has(id)).map(name);
      const removed = [...before].filter((id) => !after.has(id)).map(name);
      const parts = [
        added.length ? `assigned ${added.join(', ')}` : '',
        removed.length ? `unassigned ${removed.join(', ')}` : '',
      ];
      return parts.filter(Boolean).join(' and ') || 'changed the assignees';
    }
    case 'property': {
      // `Project: ODP, DAE`; without `to`, the value went.
      const [field = 'a property', value = ''] = (to ?? from ?? '').split(/: (.*)/s);
      return to ? `set ${field} to ${value}` : `cleared ${field}`;
    }
    case 'sprint':
      if (from && to) return `moved it from ${from} to ${to}`;
      return to ? `planned it into ${to}` : `took it out of ${from ?? 'its sprint'}`;
    case 'archived':
      return 'archived it';
    case 'restored':
      return 'brought it back';
    case 'run':
      return `started a headless run, “${to ?? ''}”`;
    case 'runEnded':
      return `finished the run “${from ?? ''}”: ${to ?? ''}`;
    default:
      return action;
  }
}

type Entry = { at: number; comment: TaskComment } | { at: number; activity: Activity };

/**
 * The task's thread, as Linear lays it out: what happened (small, muted) and the comments (in full), oldest first, then
 * a field to comment. Agents comment and change tasks through the boards MCP server; they show as such.
 */
export function TaskActivityFeed({
  project,
  task,
  actions,
}: {
  project: Project;
  task: Task;
  actions: ProjectActions;
}) {
  const [draft, setDraft] = useState('');
  const shared = useSharedContext();
  // A shared board offline, or the user a viewer: the thread reads, takes no comment.
  const readOnly = useReadOnly();
  const nameOf = useAssigneeOf(project);
  const entries: Entry[] = [
    ...(task.comments ?? []).map((comment) => ({ at: comment.createdAt, comment })),
    // A comment shows itself.
    ...(task.activity ?? []).filter((a) => a.action !== 'commented').map((activity) => ({ at: activity.at, activity })),
  ].sort((a, b) => a.at - b.at);

  // The comment shows and the box empties at once; a failure puts the words back, unless something new was typed.
  async function send() {
    const body = draft.trim();
    if (!body) return;
    setDraft('');
    if (!(await actions.addTaskComment(project.id, task.id, body))) setDraft((now) => now || body);
  }

  return (
    <section aria-label="Activity" className="flex flex-col gap-3">
      <h3 className="font-medium">Activity</h3>
      {entries.length > 0 && (
        <ol className="flex flex-col gap-2.5">
          {entries.map((entry) =>
            'comment' in entry ? (
              <CommentItem
                key={entry.comment.id}
                comment={entry.comment}
                me={shared?.login ?? null}
                readOnly={readOnly}
                onDelete={() => void actions.deleteTaskComment(project.id, task.id, entry.comment.id)}
              />
            ) : (
              <li
                key={`${entry.activity.at}-${entry.activity.action}`}
                className="flex items-center gap-2 pl-1 text-xs text-muted"
              >
                <ActorMark actor={entry.activity.actor} />
                <span className="min-w-0">
                  <span className="text-foreground/80">{actorName(entry.activity.actor)}</span>{' '}
                  {sentence(entry.activity, (id) => nameOf(id)?.name ?? 'someone', project)}
                </span>
                <span className="shrink-0 text-faint" title={new Date(entry.at).toLocaleString()}>
                  · {formatAgo(entry.at / 1000)}
                </span>
              </li>
            ),
          )}
        </ol>
      )}
      {!readOnly && (
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-window/40 px-3 py-2 focus-within:border-border-strong">
          <MarkdownEditor
            label="Comment"
            placeholder="Leave a comment…"
            value={draft}
            onChange={setDraft}
            onSubmit={() => void send()}
          />
          <div className="flex items-center justify-end gap-2">
            <span className="text-xs text-faint">{keyLabel('⌘↵')}</span>
            <Button variant="primary" disabled={!draft.trim()} onClick={() => void send()}>
              Comment
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

export function ActorMark({ actor }: { actor: TaskActor }) {
  const { login, agent } = actorParts(actor);
  if (login)
    return (
      <span className="relative shrink-0" aria-hidden>
        <LoginAvatar login={login} className="size-4 text-[9px]" />
        {agent && (
          <RobotIcon className="absolute -right-1 -bottom-1 size-2.5 rounded-full bg-panel text-accent ring-1 ring-panel" />
        )}
      </span>
    );
  if (!agent) return <span className="size-1.5 shrink-0 rounded-full bg-faint" aria-hidden />;
  return <RobotIcon className="size-3.5 shrink-0 text-accent" aria-hidden />;
}

function CommentItem({
  comment,
  me,
  readOnly,
  onDelete,
}: {
  comment: TaskComment;
  me: string | null;
  readOnly: boolean;
  onDelete: () => void;
}) {
  const html = DOMPurify.sanitize(marked.parse(comment.body, { async: false }));
  return (
    <li className="group/comment flex flex-col gap-1 rounded-lg border border-border px-3 py-2.5">
      <header className="flex items-center gap-2 text-xs">
        <ActorMark actor={comment.author} />
        <span className="font-medium">{actorName(comment.author)}</span>
        <span className="text-faint" title={new Date(comment.createdAt).toLocaleString()}>
          {formatAgo(comment.createdAt / 1000)}
        </span>
        {!readOnly && (comment.author === 'you' || (me !== null && comment.author === me)) && (
          <IconButton
            label="Delete the comment"
            onClick={onDelete}
            className="ml-auto opacity-0 group-hover/comment:opacity-100 focus-visible:opacity-100"
          >
            <TrashIcon className="size-3.5" />
          </IconButton>
        )}
      </header>
      <div className="readme text-[13px]" dangerouslySetInnerHTML={{ __html: html }} />
    </li>
  );
}
