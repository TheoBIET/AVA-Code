import {
  CircleNotchIcon,
  CopyIcon,
  DatabaseIcon,
  GitBranchIcon,
  PictureInPictureIcon,
  TargetIcon,
  TreeStructureIcon,
  XIcon,
} from '@getnothing/icons';
import { listen } from '@tauri-apps/api/event';
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { GOAL_CHANGED, sendToAgent } from '@/lib/agentInput';
import {
  AGENT_NAMES,
  api,
  errorMessage,
  type GoalStep,
  type Isolation,
  type Project,
  type ProjectSessions,
  type Run,
  type Session,
  type SessionGoal,
} from '@/lib/api';
import { finished } from '@/lib/automations';
import { keep, peek } from '@/lib/cache';
import { baseName, formatAgo } from '@/lib/format';
import { native } from '@/lib/native';
import { notify } from '@/lib/notify';
import { requestPopout } from '@/lib/popout';

import { AgentMark } from './AgentMark';
import { MarkdownEditor } from './MarkdownEditor';
import { type TabOption, Tabs } from './Tabs';
import { Button, IconButton, Input } from './ui';

/** Opens a session's side panel: its goal, ports and database, or the side chat (with a question to ask). */
export const SESSION_PANEL = 'ava-session-panel';
type Part = 'session' | 'aside';
type Request = { projectId: string; path: string; part: Part; question?: string };

function isRequest(value: unknown): value is Request {
  return typeof value === 'object' && value !== null && 'projectId' in value && 'path' in value && 'part' in value;
}

export function openSessionPanel(projectId: string, path: string, part: Part = 'session', question?: string) {
  window.dispatchEvent(new CustomEvent<Request>(SESSION_PANEL, { detail: { projectId, path, part, question } }));
}

const PARTS: TabOption<Part>[] = [
  { id: 'session', label: 'Goal and setup' },
  { id: 'aside', label: 'Ask aside' },
];

/**
 * A session's side panel, floating on the right of the project: its goal and how far the agent got, the ports and
 * database it runs with of its own, and `/btw`, a side chat that reads what the session knows while its agent keeps
 * working. Opened from the session's menu, the chat's bar, `/btw` or `/goal` in a chat.
 */
export function SessionPanelHost({ project }: { project: Project }) {
  const [request, setRequest] = useState<Request | null>(null);
  useEffect(() => {
    const open = (e: Event) => {
      if (!(e instanceof CustomEvent)) return;
      const detail: unknown = e.detail;
      if (isRequest(detail) && detail.projectId === project.id) setRequest(detail);
    };
    window.addEventListener(SESSION_PANEL, open);
    return () => window.removeEventListener(SESSION_PANEL, open);
  }, [project.id]);
  if (!request) return null;
  return (
    <SessionPanel
      key={request.path}
      project={project}
      path={request.path}
      part={request.part}
      question={request.question}
      onPart={(part) => setRequest({ ...request, part, question: undefined })}
      onClose={() => setRequest(null)}
    />
  );
}

/** The session at `path`, from what the sidebar read last, then fresh. */
function useSession(project: Project, path: string): [Session | null, () => void] {
  const key = `sessions:${project.id}`;
  const find = (data: ProjectSessions | null) => data?.sessions.find((s) => s.path === path) ?? null;
  const [session, setSession] = useState<Session | null>(() => find(peek<ProjectSessions>(key)));
  const load = useCallback(() => {
    api.projectSessions(project.id).then(
      (data) => setSession(find(keep(key, data))),
      () => {},
    );
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `find` reads `path` only.
  }, [project.id, key, path]);
  useEffect(() => {
    load();
    const changed = () => load();
    window.addEventListener(GOAL_CHANGED, changed);
    return () => window.removeEventListener(GOAL_CHANGED, changed);
  }, [load]);
  return [session, load];
}

function SessionPanel({
  project,
  path,
  part,
  question,
  onPart,
  onClose,
}: {
  project: Project;
  path: string;
  part: Part;
  question?: string;
  onPart: (part: Part) => void;
  onClose: () => void;
}) {
  const [session, reload] = useSession(project, path);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  const name = session?.name ?? baseName(path);
  return (
    <aside
      data-covers-browser
      aria-label={`Session ${name}`}
      className="glass fixed top-[60px] right-3 bottom-10 z-40 flex w-[380px] max-w-[calc(100vw-24px)] animate-lift flex-col rounded-glass glass-strong"
    >
      <header className="flex items-center gap-2.5 px-4 pt-3.5 pb-2">
        <AgentMark kind={session?.agent ?? null} size={24} ring="var(--color-glass-ring)" />
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate text-[13px] font-semibold">{name}</h2>
          {session?.branch && (
            <span className="flex min-w-0 items-center gap-1 text-xs text-muted">
              <GitBranchIcon className="size-3 shrink-0" />
              <span className="truncate font-mono text-[11.5px]">{session.branch}</span>
            </span>
          )}
        </div>
        <IconButton
          label="Open the session in a new window"
          onClick={() => requestPopout({ projectId: project.id, session: path }) && onClose()}
        >
          <PictureInPictureIcon className="size-4" />
        </IconButton>
        <IconButton label="Close" onClick={onClose}>
          <XIcon className="size-4" />
        </IconButton>
      </header>
      <div className="px-3 pb-2">
        <Tabs label="Session" value={part} options={PARTS} onChange={onPart} className="[&>button]:flex-1" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {part === 'session' ? (
          <>
            <GoalSection project={project} path={path} session={session} onChanged={reload} />
            <IsolationSection path={path} />
          </>
        ) : (
          <AsideChat project={project} path={path} session={session} question={question} />
        )}
      </div>
    </aside>
  );
}

function Section({
  title,
  icon,
  aside,
  children,
}: {
  title: string;
  icon: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2.5 px-4 py-3.5 [&+&]:shadow-[0_-1px_0_var(--color-border)]">
      <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted">
        {icon}
        <span className="flex-1">{title}</span>
        {aside}
      </h3>
      {children}
    </section>
  );
}

const BAR_TONES: Record<SessionGoal['status'], string> = {
  active: 'bg-accent',
  met: 'bg-success',
  capped: 'bg-warning',
  paused: 'bg-warning',
};

const GOAL_WORDS: Record<SessionGoal['status'], { word: string; tone: string }> = {
  active: { word: 'Working on it', tone: 'text-accent-text' },
  met: { word: 'Met', tone: 'text-success' },
  capped: { word: 'Stopped at the cap', tone: 'text-warning' },
  paused: { word: 'Paused', tone: 'text-warning' },
};

/** Sends `text` to the session's agent; says so when none is open there. */
function deliver(path: string, text: string, what: string): boolean {
  if (sendToAgent(path, text)) return true;
  notify.info(`${what} saved`, 'No agent is open in this session: open it, then send it again from here.');
  return false;
}

/** The goal: set it, see the turns and the agent's last words, clear it. */
function GoalSection({
  project,
  path,
  session,
  onChanged,
}: {
  project: Project;
  path: string;
  session: Session | null;
  onChanged: () => void;
}) {
  const goal = session?.goal ?? null;
  const [text, setText] = useState('');
  const [turns, setTurns] = useState(8);
  const [busy, setBusy] = useState(false);
  const agent = session?.agent ?? null;
  const told = () => {
    onChanged();
    window.dispatchEvent(new CustomEvent(GOAL_CHANGED, { detail: path }));
  };

  async function set(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const start = await api.setSessionGoal(project.id, path, text, agent, turns);
      deliver(path, start.prompt, 'Goal');
      setText('');
      told();
    } catch (e) {
      notify.error('Couldn’t set the goal', e);
    }
    setBusy(false);
  }

  async function clear() {
    try {
      const say = await api.clearSessionGoal(project.id, path);
      if (say) sendToAgent(path, say);
      told();
    } catch (e) {
      notify.error('Couldn’t clear the goal', e);
    }
  }

  if (goal) {
    const words = GOAL_WORDS[goal.status];
    const share = Math.min(1, goal.turns / Math.max(1, goal.maxTurns));
    return (
      <Section
        title="Goal"
        icon={<TargetIcon className="size-3.5" />}
        aside={<span className={`font-medium ${words.tone}`}>{words.word}</span>}
      >
        <p className="text-[13px] leading-[19px] font-medium">{goal.text}</p>
        {goal.native ? (
          <p className="num text-xs text-muted">
            {goal.turns === 1 ? '1 check' : `${goal.turns} checks`} · Claude Code’s own <code>/goal</code> keeps it
            working until the condition holds
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            <div className="flex justify-between text-xs text-muted">
              <span>AVA re-prompts at each turn’s end until the agent says GOAL MET</span>
              <span className="num shrink-0 pl-2 text-foreground">
                {goal.turns} / {goal.maxTurns}
              </span>
            </div>
            <span className="h-1 overflow-hidden rounded-full bg-border" aria-hidden="true">
              <span
                className={`block h-full rounded-full ${BAR_TONES[goal.status]}`}
                style={{ width: `${(goal.status === 'met' ? 1 : share) * 100}%` }}
              />
            </span>
          </div>
        )}
        {goal.last && (
          <blockquote className="rounded-control bg-plate-2 px-2.5 py-2 text-xs leading-[17px] text-muted">
            <span className="text-faint">Last turn · {formatAgo(goal.updatedAt / 1000)}</span>
            <br />
            {goal.last}
          </blockquote>
        )}
        <div className="flex gap-2">
          {goal.status === 'active' && !goal.native && (
            <Button
              variant="secondary"
              onClick={() =>
                deliver(path, `Continue toward the goal: ${goal.text}. If it is fully met, say GOAL MET.`, 'Goal')
              }
            >
              Nudge now
            </Button>
          )}
          <Button variant="ghost" onClick={() => void clear()}>
            Clear goal
          </Button>
        </div>
      </Section>
    );
  }
  return (
    <Section title="Goal" icon={<TargetIcon className="size-3.5" />}>
      <form onSubmit={(e) => void set(e)} className="flex flex-col gap-2">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="The checkout tests pass on Safari"
          aria-label="The session's goal"
          maxLength={500}
        />
        <p className="text-xs leading-[17px] text-muted">
          {agent === 'claude'
            ? 'Claude Code checks it with its own /goal when your version has it; otherwise AVA re-prompts it at each turn’s end until it says GOAL MET.'
            : `AVA re-prompts ${agent ? AGENT_NAMES[agent] : 'the agent'} at each turn’s end until it says GOAL MET.`}
        </p>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs text-muted">
            Up to
            <select
              value={turns}
              onChange={(e) => setTurns(Number(e.target.value))}
              className="h-7 rounded-control border border-border-strong bg-panel px-1.5 text-xs"
            >
              {[3, 5, 8, 12, 20].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            turns
          </label>
          <span className="flex-1" />
          <Button type="submit" variant="primary" disabled={!text.trim() || busy}>
            Set goal
          </Button>
        </div>
      </form>
    </Section>
  );
}

const DB_NAMES = { postgres: 'Postgres', mysql: 'MySQL', sqlite: 'SQLite' } as const;

/** The session's own ports and database, as `.env.ava` has them. */
function IsolationSection({ path }: { path: string }) {
  const [isolation, setIsolation] = useState<Isolation | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.sessionIsolation(path).then(setIsolation, (e: unknown) => setError(errorMessage(e)));
  }, [path]);
  const copy = (text: string) => {
    void navigator.clipboard.writeText(text);
    notify.success('Copied', text);
  };
  return (
    <>
      <Section title="Ports of its own" icon={<TreeStructureIcon className="size-3.5" />}>
        {error && <p className="text-xs text-danger">{error}</p>}
        {!isolation && !error && <p className="text-xs text-muted">Reading the project’s env files…</p>}
        {isolation && (
          <>
            <ul className="-mx-1.5 flex flex-col">
              {isolation.ports.map((p) => (
                <li key={p.name}>
                  <button
                    type="button"
                    onClick={() => copy(`${p.name}=${p.port}`)}
                    title={`Copy ${p.name}=${p.port}`}
                    className="flex h-7 w-full cursor-default items-center gap-2 rounded-[7px] px-1.5 text-left hover:bg-hover"
                  >
                    <code className="flex-1 font-mono text-[11.5px] text-muted">{p.name}</code>
                    <span className="num font-mono text-[12px]">{p.port}</span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="text-xs leading-[17px] text-muted">
              Its terminals, chats and runs get them, so its dev server never takes another session’s port.
            </p>
          </>
        )}
      </Section>
      {isolation && (
        <Section title="Database" icon={<DatabaseIcon className="size-3.5" />}>
          {isolation.database ? (
            <>
              <p className="text-[13px]">
                {DB_NAMES[isolation.database.kind]}{' '}
                <code className="font-mono text-[12px] font-medium">{isolation.database.name}</code>
                <span className="text-muted"> in place of </span>
                <code className="font-mono text-[12px] text-muted">{isolation.database.original}</code>
              </p>
              <button
                type="button"
                onClick={() => copy(`${isolation.database?.variable}=${isolation.database?.url}`)}
                className="flex min-w-0 cursor-default items-center gap-1.5 rounded-[7px] bg-plate-2 px-2 py-1.5 text-left hover:bg-hover"
                title="Copy"
              >
                <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted">
                  {isolation.database.variable}={isolation.database.url}
                </code>
                <CopyIcon className="size-3 shrink-0 text-faint" />
              </button>
              <p className="text-xs leading-[17px] text-muted">
                From {isolation.database.source}. Create it once (migrations, a seed) before the app needs it.
              </p>
            </>
          ) : (
            <p className="text-xs leading-[17px] text-muted">
              No local database in the project’s env files or docker-compose: the session uses what the project does.
            </p>
          )}
          <p className="truncate font-mono text-[11px] text-faint" title={isolation.file}>
            {baseName(isolation.file)} · kept out of git
          </p>
        </Section>
      )}
    </>
  );
}

/** `/btw`: questions asked aside, each a read-only run in the session's folder, with what the session knows. */
function AsideChat({
  project,
  path,
  session,
  question,
}: {
  project: Project;
  path: string;
  session: Session | null;
  question?: string;
}) {
  const [asides, setAsides] = useState<Run[] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const asked = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const load = useCallback(() => {
    api.sessionAsides(path).then(setAsides, () => setAsides([]));
  }, [path]);
  const live = asides?.some((r) => !finished(r.status)) ?? false;
  useEffect(() => {
    load();
    if (native) {
      const off = listen<Run>('runs-changed', (e) => {
        if (e.payload.aside === path) load();
      });
      return () => void off.then((f) => f());
    }
  }, [load, path]);
  // The preview has no events: it reads again while an answer is coming.
  useEffect(() => {
    if (native || !live) return;
    const timer = window.setInterval(load, 1500);
    return () => window.clearInterval(timer);
  }, [live, load]);
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [asides?.length, live]);

  const ask = useCallback(
    async (words: string) => {
      const q = words.trim();
      if (!q) return;
      setBusy(true);
      try {
        const run = await api.sessionAside(project.id, path, q, null);
        setAsides((a) => [...(a ?? []), run]);
        setText('');
      } catch (e) {
        notify.error('Couldn’t ask aside', e);
      }
      setBusy(false);
    },
    [project.id, path],
  );
  // `/btw <question>` from a chat: asked once on arrival.
  useEffect(() => {
    if (!question || asked.current === question) return;
    asked.current = question;
    void ask(question);
  }, [question, ask]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={list} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
        {asides?.length === 0 && (
          <p className="text-[12.5px] leading-[18px] text-muted">
            Ask anything about this session while {session?.agent ? AGENT_NAMES[session.agent] : 'its agent'} keeps
            working: why it chose an approach, what is left, where something lives. The answer reads its task, branch,
            changes and last messages, and changes nothing.
          </p>
        )}
        {asides?.map((run) => (
          <AsideItem key={run.id} run={run} />
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(text);
        }}
        className="flex items-center gap-2 px-3 pt-2 pb-3 shadow-[0_-1px_0_var(--color-border)]"
      >
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Ask aside, /btw…"
          aria-label="Ask aside"
          className="flex-1"
        />
        <Button type="submit" variant="primary" disabled={!text.trim() || busy}>
          Ask
        </Button>
      </form>
    </div>
  );
}

function AsideItem({ run }: { run: Run }) {
  const live = !finished(run.status);
  return (
    <article className="flex flex-col gap-1.5">
      <p className="self-end rounded-[12px] rounded-br-[4px] bg-accent-soft px-2.5 py-1.5 text-[12.5px] leading-[18px] text-foreground">
        {run.title}
      </p>
      {live && (
        <p className="flex items-center gap-1.5 text-xs text-muted">
          <CircleNotchIcon className="size-3.5 animate-spin text-accent-text" />
          {run.status === 'queued' ? 'Waiting for its turn…' : 'Reading the session…'}
        </p>
      )}
      {run.result && (
        <div className="text-[12.5px] [&_.ProseMirror]:text-[12.5px] [&_.ProseMirror]:leading-[19px]">
          <MarkdownEditor readOnly label="The answer" value={run.result} />
        </div>
      )}
      {!live && !run.result && <p className="text-xs text-danger">{run.error ?? 'No answer.'}</p>}
      {!live && (
        <span className="num text-[11px] text-faint">
          {AGENT_NAMES[run.agent]} · read-only · {formatAgo((run.endedAt ?? run.createdAt) / 1000)}
          {run.costUsd !== null && ` · $${run.costUsd.toFixed(2)}`}
        </span>
      )}
    </article>
  );
}

/** A goal's next prompt goes to the session's agent: at each turn's end, AVA's loop says "continue toward…". */
export function useGoalLoop() {
  useEffect(() => {
    if (!native) return;
    const off = listen<GoalStep>('session-goal', ({ payload }) => {
      if (payload.prompt) sendToAgent(payload.path, payload.prompt);
      window.dispatchEvent(new CustomEvent(GOAL_CHANGED, { detail: payload.path }));
      if (payload.goal.status === 'met' && payload.prompt === null) notify.success('Goal met', payload.goal.text);
      else if (payload.goal.status === 'capped')
        notify.warning('Goal not met', `Stopped after ${payload.goal.turns} turns: ${payload.goal.text}`, {
          label: 'Show',
          onClick: () => openSessionPanel(payload.projectId, payload.path, 'session'),
        });
    });
    return () => void off.then((f) => f());
  }, []);
}
