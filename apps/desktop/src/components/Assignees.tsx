import { createContext, useContext, useEffect, useState } from 'react';

import { type Person, type Project, type Task, api } from '@/lib/api';
import { keep, peek } from '@/lib/cache';

type People = Record<string, Person[]>;

/** The people of each linked pull request on the board, by its URL. */
const AssigneesContext = createContext<People>({});

const isPullRequest = (url: string | null): url is string =>
  Boolean(url && /^https:\/\/github\.com\/.+\/pull\/\d+/.test(url));

/**
 * Reads, for a whole board at once, who worked on each task's pull request: its author, then whoever wrote its commits.
 * Again when a link changes and when AVA comes back to the front.
 */
export function AssigneesProvider({ project, children }: { project: Project; children: React.ReactNode }) {
  const key = `assignees:${project.id}`;
  const [people, setPeople] = useState<People>(() => peek<People>(key) ?? {});
  const urls = [...new Set(project.tasks.map((t) => t.pullRequest).filter(isPullRequest))].sort();
  const wanted = urls.join(' ');

  useEffect(() => {
    if (!wanted) return undefined;
    const load = () =>
      void api.pullRequestPeople(wanted.split(' ')).then(
        (found) => setPeople(keep(key, found)),
        () => {},
      );
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [key, wanted]);

  return <AssigneesContext value={people}>{children}</AssigneesContext>;
}

/** The task's assignees: the people of its pull request, when it has one. */
export function useAssignees(pullRequest: string | null): Person[] {
  const people = useContext(AssigneesContext);
  return pullRequest ? (people[pullRequest] ?? []) : [];
}

/**
 * The task's assignees: the people of its pull request, then those of its sub-tasks' (two levels down), each once. A
 * sub-task's assignee shows on its parent.
 */
export function useTaskAssignees(tasks: Task[], task: Task): Person[] {
  return assigneesOf(useContext(AssigneesContext), tasks, task);
}

/** The pull requests' people of the whole board, by URL, for sorting by assignee. */
export function usePullRequestPeople(): People {
  return useContext(AssigneesContext);
}

/** What useTaskAssignees gives, from the board's people. */
export function assigneesOf(people: People, tasks: Task[], task: Task): Person[] {
  const out: Person[] = [];
  const seen = new Set<string>();
  const walk = (t: Task, depth: number) => {
    for (const person of t.pullRequest ? (people[t.pullRequest] ?? []) : []) {
      if (seen.has(person.login)) continue;
      seen.add(person.login);
      out.push(person);
    }
    if (depth >= 2) return;
    for (const sub of tasks) if (sub.parentId === t.id && !sub.archived) walk(sub, depth + 1);
  };
  walk(task, 0);
  return out;
}

/** GitHub serves an avatar at the size asked. */
function sized(url: string, px: number): string {
  if (!url.startsWith('https://avatars.githubusercontent.com/')) return url;
  return `${url}${url.includes('?') ? '&' : '?'}s=${px}`;
}

/** Squircle avatars, overlapping as on Trello; past `max`, a count. */
export function AvatarStack({ people, max = 3, size = 20 }: { people: Person[]; max?: number; size?: number }) {
  if (people.length === 0) return null;
  const shown = people.slice(0, people.length > max ? max - 1 : max);
  const more = people.length - shown.length;
  const radius = Math.round(size * 0.3);
  return (
    <span className="flex shrink-0 items-center" title={people.map((p) => p.login).join(', ')}>
      {shown.map((person, i) => (
        <img
          key={person.login}
          src={sized(person.avatarUrl, size * 2)}
          alt={person.login}
          width={size}
          height={size}
          loading="lazy"
          style={{ width: size, height: size, borderRadius: radius, marginLeft: i === 0 ? 0 : -size / 4 }}
          className="bg-hover ring-2 ring-panel"
        />
      ))}
      {more > 0 && (
        <span
          style={{ height: size, minWidth: size, borderRadius: radius, marginLeft: -size / 4 }}
          className="grid place-items-center bg-active px-1 text-[10px] font-medium text-muted tabular-nums ring-2 ring-panel"
        >
          +{more}
        </span>
      )}
    </span>
  );
}
