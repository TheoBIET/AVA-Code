import { createContext, useContext, useEffect, useState } from 'react';

import { type Bot, type GitHubAccount, type GitHubPerson, type Project, type Task, api, logFailure } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { assigneesOf } from '@/lib/tasks';
import { botOf } from '@/lib/workforce';

import type { MenuItem } from './Overlay';
import { BotAvatar } from './team/BotAvatar';

/**
 * Someone a task can be assigned to, people and bots alike: the user (`you`), one of the project's people (a teammate
 * added by name or met on GitHub, or a bot of theirs), or a team member (one of the user's bots).
 */
export type Assignee = {
  id: string;
  /** As shown: "Lucas", "Codex (Lucas)", "Developer". */
  name: string;
  kind: 'you' | 'person' | 'bot';
  avatarUrl: string | null;
  /** The team member's bot, for its face. */
  bot: Bot | null;
};

/** The user's GitHub account: the face and name of `you`. */
const AccountContext = createContext<GitHubAccount | null>(null);

const ACCOUNT_KEY = 'github.account';
const isPullRequest = (url: string | null): url is string =>
  Boolean(url && /^https:\/\/github\.com\/.+\/pull\/\d+/.test(url));

/**
 * Around a board: knows the user's account, and asks AVA to assign the people of the tasks' pull requests (once each;
 * the board follows the change). Again when a link changes and when AVA comes back to the front.
 */
export function AssigneesProvider({ project, children }: { project: Project; children: React.ReactNode }) {
  const [account, setAccount] = useState<GitHubAccount | null>(() => peek<GitHubAccount>(ACCOUNT_KEY));
  useEffect(() => {
    void api.gitHubAccount().then(
      (found) => found && setAccount(keep(ACCOUNT_KEY, found)),
      () => {},
    );
  }, []);
  const wanted = [...new Set(project.tasks.map((t) => t.pullRequest).filter(isPullRequest))].sort().join(' ');
  useEffect(() => {
    if (!wanted) return undefined;
    const sync = () => void api.syncTaskPeople(project.id).catch(logFailure('Couldn’t sync the task people'));
    sync();
    window.addEventListener('focus', sync);
    return () => window.removeEventListener('focus', sync);
  }, [project.id, wanted]);
  return <AccountContext value={account}>{children}</AccountContext>;
}

/** Resolves assignee ids in the project: the bots from the cache `useBots` fills, the user from the account. */
export function useAssigneeOf(project: Project): (id: string) => Assignee | null {
  const account = useContext(AccountContext);
  const bots = peek<Bot[]>('workforce.bots') ?? [];
  return (id) => assigneeOf(project, bots, account, id);
}

export function assigneeOf(project: Project, bots: Bot[], account: GitHubAccount | null, id: string): Assignee | null {
  if (id === 'you') {
    return {
      id,
      name: account?.name || account?.login || 'You',
      kind: 'you',
      avatarUrl: account?.avatarUrl ?? null,
      bot: null,
    };
  }
  const people = project.team?.people ?? [];
  const person = people.find((p) => p.id === id);
  if (person) {
    const owner = person.owner ? people.find((p) => p.id === person.owner) : null;
    return {
      id,
      name: owner ? `${person.name} (${owner.name})` : person.name,
      kind: owner ? 'bot' : 'person',
      avatarUrl: person.avatarUrl ?? null,
      bot: null,
    };
  }
  const member = project.team?.members.find((m) => m.id === id);
  if (!member) return null;
  const bot = botOf(project, bots, member);
  return { id, name: bot?.name ?? 'A bot', kind: 'bot', avatarUrl: null, bot };
}

/**
 * The task's assignees, its own first then its sub-tasks' (`assigneesOf`), those no longer in the project left out.
 * `fromSubTasks` marks the ones only a sub-task has.
 */
export function useTaskAssignees(project: Project, task: Task): (Assignee & { fromSubTasks?: true })[] {
  const of = useAssigneeOf(project);
  const { own, fromSubTasks } = assigneesOf(project.tasks, task);
  return [
    ...own.flatMap((id) => of(id) ?? []),
    ...fromSubTasks.flatMap((id) => {
      const who = of(id);
      return who ? [{ ...who, fromSubTasks: true as const }] : [];
    }),
  ];
}

/** Everyone a task of the project can be given to: the user and the people first, then the bots. */
export function useEveryone(project: Project): Assignee[] {
  const of = useAssigneeOf(project);
  const ids = [
    'you',
    ...(project.team?.people ?? []).map((p) => p.id),
    ...(project.team?.members ?? []).filter((m) => m.enabled).map((m) => m.id),
  ];
  const all = ids.flatMap((id) => of(id) ?? []);
  return [...all.filter((a) => a.kind !== 'bot'), ...all.filter((a) => a.kind === 'bot')];
}

/** Who committed to the project's GitHub repositories and is not one of its people yet. */
export function useRepoPeople(project: Project): GitHubPerson[] {
  const key = `repoPeople:${project.id}`;
  const [found, setFound] = useState<GitHubPerson[]>(() => peek<GitHubPerson[]>(key) ?? []);
  useEffect(() => {
    void api.repoPeople(project.id).then(
      (list) => setFound(keep(key, list)),
      () => {},
    );
  }, [key, project.id]);
  const known = new Set((project.team?.people ?? []).flatMap((p) => (p.login ? [p.login.toLowerCase()] : [])));
  const me = useContext(AccountContext)?.login.toLowerCase();
  return found.filter((p) => !known.has(p.login.toLowerCase()) && p.login.toLowerCase() !== me);
}

/**
 * The picker's items: everyone, ticked when on all the tasks, then the repositories' committers and someone new.
 * `onToggle` adds or removes an assignee; `onGitHub` assigns a committer; `onSomeoneElse` asks for a name.
 */
export function assigneeItems({
  everyone,
  committers,
  isOn,
  onToggle,
  onGitHub,
  onSomeoneElse,
}: {
  everyone: Assignee[];
  committers: GitHubPerson[];
  isOn: (id: string) => boolean;
  onToggle: (id: string) => void;
  onGitHub?: (person: GitHubPerson) => void;
  onSomeoneElse?: () => void;
}): MenuItem[] {
  const row = (a: Assignee): MenuItem => ({
    label: a.kind === 'you' ? `${a.name} (you)` : a.name,
    mark: <AssigneeAvatar assignee={a} size={16} />,
    checked: isOn(a.id),
    onSelect: () => onToggle(a.id),
  });
  const people = everyone.filter((a) => a.kind !== 'bot');
  const bots = everyone.filter((a) => a.kind === 'bot');
  return [
    ...people.map(row),
    ...(bots.length ? ['separator' as const, ...bots.map(row)] : []),
    ...(onGitHub && committers.length
      ? [
          'separator' as const,
          {
            label: 'From GitHub',
            hint: `${committers.length}`,
            submenu: committers.map((p) => ({
              label: p.name ?? p.login,
              hint: p.name ? p.login : undefined,
              mark: <Face name={p.login} url={p.avatarUrl} size={16} />,
              onSelect: () => onGitHub(p),
            })),
          },
        ]
      : []),
    ...(onSomeoneElse ? ['separator' as const, { label: 'Someone else…', onSelect: onSomeoneElse }] : []),
  ];
}

/** GitHub serves an avatar at the size asked. */
function sized(url: string, px: number): string {
  if (!url.startsWith('https://avatars.githubusercontent.com/')) return url;
  return `${url}${url.includes('?') ? '&' : '?'}s=${px}`;
}

/** A picture, or the name's initials on a quiet squircle. */
function Face({ name, url, size }: { name: string; url: string | null; size: number }) {
  const radius = Math.round(size * 0.3);
  if (url) {
    return (
      <img
        src={sized(url, size * 2)}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        style={{ width: size, height: size, borderRadius: radius }}
        className="shrink-0 bg-hover"
      />
    );
  }
  // "Copilot (Mara Lindqvist)": the bot's own name.
  const initials = (name.split(' (')[0] ?? name)
    .split(/\s+/)
    .flatMap((w) => /\p{L}|\d/u.exec(w)?.[0] ?? [])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return (
    <span
      aria-hidden
      style={{ width: size, height: size, borderRadius: radius, fontSize: Math.max(8, Math.round(size * 0.42)) }}
      className="grid shrink-0 place-items-center bg-active font-medium text-muted select-none"
    >
      {initials || '?'}
    </span>
  );
}

/** An assignee's face: a person's picture or initials, a bot's emoji. */
export function AssigneeAvatar({ assignee, size = 20 }: { assignee: Assignee; size?: number }) {
  if (assignee.bot) return <BotAvatar bot={assignee.bot} size={size} />;
  return <Face name={assignee.name} url={assignee.avatarUrl} size={size} />;
}

/** Faces overlapping as on Trello; past `max`, a count. */
export function AvatarStack({ people, max = 3, size = 20 }: { people: Assignee[]; max?: number; size?: number }) {
  if (people.length === 0) return null;
  const shown = people.slice(0, people.length > max ? max - 1 : max);
  const more = people.length - shown.length;
  const radius = Math.round(size * 0.3);
  return (
    <span className="flex shrink-0 items-center" title={people.map((p) => p.name).join(', ')}>
      {shown.map((person, i) => (
        <span
          key={person.id}
          style={{ marginLeft: i === 0 ? 0 : -size / 4, borderRadius: radius + 1 }}
          className="flex ring-2 ring-panel"
        >
          <AssigneeAvatar assignee={person} size={size} />
        </span>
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
