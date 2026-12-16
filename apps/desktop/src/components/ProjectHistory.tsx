import { useMemo, useState } from 'react';

import type { Project, TaskActivity } from '@/lib/api';
import { formatAgo } from '@/lib/format';

import { useAssigneeOf } from './Assignees';
import { ActorMark, actorName, sentence } from './TaskActivity';
import { Button } from './ui';

type Entry = { key: string; activity: TaskActivity; task: string | null };

/** What a change to the project itself says, after its actor's name. */
function projectSentence({ action, from, to }: TaskActivity): string {
  switch (action) {
    case 'renamed':
      return `renamed the project “${to ?? ''}”`;
    case 'description':
      return 'edited the description';
    case 'serviceAdded':
      return `added the service ${to ?? ''}`;
    case 'serviceRemoved':
      return `removed the service ${from ?? ''}`;
    case 'serviceRenamed':
      return `renamed the service ${from ?? ''} to ${to ?? ''}`;
    case 'serviceRepo':
      return to ? `linked ${from ?? 'a service'} to ${to}` : `unlinked the repository of ${from ?? 'a service'}`;
    case 'setting':
      return to ? `set ${to}` : `put ${from ?? 'a setting'} back to the default`;
    default:
      return action;
  }
}

const PAGE = 200;

/** Who changed what, and when, on a project: its own changes and every task's, newest first, by day. */
export function ProjectHistory({ project }: { project: Project }) {
  const [who, setWho] = useState('');
  const [what, setWhat] = useState<'' | 'tasks' | 'project'>('');
  const nameOf = useAssigneeOf(project);
  const [shown, setShown] = useState(PAGE);

  const all = useMemo(() => {
    const own: Entry[] = (project.history ?? []).map((a, i) => ({ key: `p${i}`, activity: a, task: null }));
    const tasks: Entry[] = project.tasks.flatMap((t) =>
      (t.activity ?? []).map((a, i) => ({ key: `${t.id}:${i}`, activity: a, task: t.title })),
    );
    return [...own, ...tasks].sort((a, b) => b.activity.at - a.activity.at);
  }, [project]);
  const actors = useMemo(() => [...new Set(all.map((e) => e.activity.actor))].sort(), [all]);
  const entries = all.filter(
    (e) => (!who || e.activity.actor === who) && (!what || (what === 'project') === (e.task === null)),
  );

  const days: { day: string; entries: Entry[] }[] = [];
  for (const entry of entries.slice(0, shown)) {
    const day = new Date(entry.activity.at).toLocaleDateString(undefined, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
    const last = days.at(-1);
    if (last?.day === day) last.entries.push(entry);
    else days.push({ day, entries: [entry] });
  }

  const select =
    'h-8 rounded-md border border-border bg-panel px-2 text-[13px] outline-none hover:border-border-strong focus-visible:border-accent';
  return (
    <section className="flex flex-col gap-5">
      <header className="flex flex-col gap-1">
        <h2 className="text-base font-medium">History</h2>
        <p className="text-[13px] text-muted">
          Who changed what on {project.name}, and when: its tasks, by you or an agent, and the project itself (name,
          services, settings).
        </p>
      </header>
      <div className="flex items-center gap-2">
        <select aria-label="Who" value={who} onChange={(e) => setWho(e.target.value)} className={select}>
          <option value="">Everyone</option>
          {actors.map((a) => (
            <option key={a} value={a}>
              {actorName(a)}
            </option>
          ))}
        </select>
        <select
          aria-label="What"
          value={what}
          onChange={(e) => {
            const value = e.target.value;
            if (value === '' || value === 'tasks' || value === 'project') setWhat(value);
          }}
          className={select}
        >
          <option value="">Tasks and project</option>
          <option value="tasks">Tasks</option>
          <option value="project">Project</option>
        </select>
        <span className="ml-auto text-xs text-muted tabular-nums">
          {entries.length} {entries.length === 1 ? 'change' : 'changes'}
        </span>
      </div>
      {days.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-[13px] text-muted">
          Nothing yet. Changes to tasks and to the project show here as they happen.
        </p>
      ) : (
        days.map(({ day, entries: list }) => (
          <div key={day} className="flex flex-col gap-1">
            <h3 className="text-xs font-medium text-muted first-letter:uppercase">{day}</h3>
            <ol className="flex flex-col">
              {list.map(({ key, activity, task }) => (
                <li key={key} className="flex min-h-7 items-center gap-2 text-[13px] text-muted">
                  <ActorMark actor={activity.actor} />
                  <span className="min-w-0 flex-1 truncate">
                    <span className="text-foreground/80">{actorName(activity.actor)}</span>{' '}
                    {task === null
                      ? projectSentence(activity)
                      : sentence(activity, (id) => nameOf(id)?.name ?? 'someone', project)}
                    {task !== null && (
                      <>
                        {' · '}
                        <span className="text-foreground">{task}</span>
                      </>
                    )}
                  </span>
                  <span className="shrink-0 text-xs text-faint" title={new Date(activity.at).toLocaleString()}>
                    {formatAgo(activity.at / 1000)}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        ))
      )}
      {entries.length > shown && (
        <Button variant="ghost" className="self-start" onClick={() => setShown(shown + PAGE)}>
          Show older changes
        </Button>
      )}
    </section>
  );
}
