import { openUrl } from '@tauri-apps/plugin-opener';
import {
  Container,
  Cpu,
  Laptop,
  MessageSquare,
  PanelRight,
  Pause,
  Play,
  Plus,
  RotateCw,
  SquareTerminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import {
  type ChatEvent,
  type HermesCronJob,
  type HermesInstall,
  type HermesSession,
  api,
  errorMessage,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { type ChatState, emptyChat, foldChat, replayChat } from '@/lib/chatRows';
import { baseName, formatAgo } from '@/lib/format';
import { dockerAction, onBrowserEvent } from '@/lib/native';
import { notify } from '@/lib/notify';
import { optimistic } from '@/lib/optimistic';
import { MACHINE } from '@/lib/platform';

import type { AgentState } from './AgentMark';
import { BrowserPane } from './BrowserPane';
import { ChatComposer, useAttachments } from './chat/ChatComposer';
import type { Focus } from './chat/ChatRows';
import { ChatSidePanel } from './chat/ChatSidePanel';
import { chatState, ChatThread, type ChatWho } from './chat/ChatThread';
import { FooterItem, ModelPicker, useMachineName } from './chat/ComposerParts';
import { PANEL_KEY, panelOpen } from './ChatPane';
import { useHermesInstall } from './HermesView';
import { MarkdownEditor, plainText } from './MarkdownEditor';
import { PLATE } from './Plates';
import { SessionGrid, SessionTile } from './SessionGrid';
import { SidebarSlot } from './SidebarSlot';
import { SkeletonList } from './Skeleton';
import { type TabOption, Tabs } from './Tabs';
import { TerminalPane } from './TerminalPane';
import { IconButton, Input } from './ui';

/**
 * The Home's Hermes tabs that fill the page: Chat, Dashboard, Automations and Logs. Each needs a Hermes in Docker:
 * `docker exec` is how AVA reaches it.
 */
function useDockerHermes() {
  const { installs, install, reload } = useHermesInstall();
  const container = install?.id.startsWith('docker:') ? install.id.slice('docker:'.length) : null;
  return { installs, install, container, reload };
}

type HermesState = 'ready' | 'starting' | 'down';

/**
 * Whether there is a Hermes in Docker (`null` while AVA looks), and whether it answers: the Home shows its tabs only
 * when there is one, and opens them once it is `ready`. Checked every second and a half while it starts, then every
 * ten seconds, so a restart (a set-up, a new MCP server) closes them again until it is back.
 */
export function useHermesState() {
  const { installs, install, container, reload } = useDockerHermes();
  const [state, setState] = useState<HermesState | null>(null);
  const id = install?.id;
  const url = install?.webapp ?? null;
  useEffect(() => {
    if (!id || !container) return;
    let stopped = false;
    let timer = 0;
    const check = () =>
      void api.hermesState(id, url).then(
        (next) => {
          if (stopped) return;
          setState(next);
          timer = window.setTimeout(check, next === 'ready' ? 10_000 : 1500);
        },
        () => {
          if (!stopped) timer = window.setTimeout(check, 3000);
        },
      );
    check();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [id, url, container]);
  return { present: installs === null ? null : container !== null, state: container ? state : null, reload };
}

/** While Hermes starts: its portrait, breathing, until its gateway answers. Stopped, a button starts it. */
export function HermesStarting({ state, onStarted }: { state: HermesState | null; onStarted: () => void }) {
  const { container } = useDockerHermes();
  const [busy, setBusy] = useState(false);
  const down = state === 'down';
  return (
    <div className="grid flex-1 animate-fade place-items-center p-10">
      <div className="flex flex-col items-center gap-6 text-center">
        <div className="relative grid size-28 place-items-center">
          {!down && (
            <>
              <span className="hermes-ring absolute inset-0 rounded-full border border-accent/60" />
              <span className="hermes-ring late absolute inset-0 rounded-full border border-accent/60" />
            </>
          )}
          <img
            src="/hermes.png"
            alt=""
            className={`relative size-28 rounded-full bg-white object-cover p-2 shadow-[0_0_40px_-8px_var(--color-accent)] ${
              down ? 'opacity-40 grayscale' : 'hermes-breathe'
            }`}
          />
        </div>
        <div className="flex flex-col gap-1">
          <p className="text-[15px] font-medium">
            {down && 'Hermes is stopped'}
            {state === 'starting' && 'Hermes is starting'}
            {(state === null || state === 'ready') && 'Looking for Hermes'}
          </p>
          <p className="text-[13px] text-muted">
            {down
              ? 'Start its container to chat with it, see its dashboard and what it does.'
              : 'Its gateway gets ready. The tabs open as soon as it answers.'}
          </p>
        </div>
        {down ? (
          <button
            type="button"
            disabled={busy || !container}
            onClick={() => {
              if (!container) return;
              setBusy(true);
              void optimistic({
                call: () => dockerAction('container', container, 'start'),
                commit: onStarted,
                error: 'Couldn’t start Hermes',
              }).then(() => setBusy(false));
            }}
            className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
          >
            <Play className="size-3.5" /> {busy ? 'Starting…' : 'Start Hermes'}
          </button>
        ) : (
          <div className="h-0.5 w-40 overflow-hidden rounded-full bg-hover">
            <div className="h-full w-1/3 animate-[ava-slide_1.1s_ease-in-out_infinite] rounded-full bg-accent motion-reduce:animate-none" />
          </div>
        )}
      </div>
    </div>
  );
}

/** Why a tab has nothing to show: no Hermes, one in a folder, or one stopped. */
function Missing({
  installs,
  install,
  what,
}: {
  installs: HermesInstall[] | null;
  install?: HermesInstall;
  what: string;
}) {
  let text = `Hermes is stopped: start its container to see ${what}.`;
  if (!installs) return <SkeletonList rows={4} label="Looking for Hermes" />;
  if (!install) text = 'Install Hermes from the Configuration tab first.';
  else if (!install.id.startsWith('docker:')) text = `AVA shows ${what} for a Hermes in Docker; this one is a folder.`;
  return (
    <div className="grid flex-1 place-items-center p-10">
      <p className="max-w-md text-center text-muted">{text}</p>
    </div>
  );
}

/** A tab that fills the page below the title bar. */
function Full({ children }: { children: ReactNode }) {
  return <div className="flex min-h-0 flex-1 animate-enter flex-col gap-3 p-3">{children}</div>;
}

/** The Hermes conversation open last, to come back to. */
const CONVERSATION_KEY = 'ava.hermes.conversation';

/**
 * Talk to Hermes as to the agents: the same thread, tool calls folded, the same composer and side panel; its
 * conversations in the sidebar, where a project's sessions are. Each message is a turn of `hermes chat` in its
 * container; the Terminal view is Hermes's own chat, for what the thread does not do.
 */
export function HermesChat() {
  const { installs, install, container } = useDockerHermes();
  if (!container || !install?.running) return <Missing installs={installs} install={install} what="its chat" />;
  return <HermesConversation key={install.id} install={install.id} container={container} />;
}

/** Hermes as the chat shows it: its portrait in a squircle, with the state's badge. */
function HermesMark({ state, size, ring }: { state: AgentState; size: number; ring: string }) {
  const badge = { working: 'bg-accent', waiting: 'bg-warning', done: 'bg-success', stopped: 'bg-danger', idle: null }[
    state
  ];
  return (
    <span
      role="img"
      aria-label={`Hermes, ${state}`}
      title={`Hermes, ${state}`}
      className="relative inline-block shrink-0"
      style={{ width: size, height: size }}
    >
      <img src="/hermes.png" alt="" className="size-full bg-white squircle object-cover p-[8%]" />
      {badge && (
        <span
          className={`absolute -right-0.5 -bottom-0.5 rounded-full ${badge}`}
          style={{ width: Math.max(6, size * 0.3), height: Math.max(6, size * 0.3), boxShadow: `0 0 0 2px ${ring}` }}
        />
      )}
    </span>
  );
}

const HERMES: ChatWho = {
  name: 'Hermes',
  mark: (state, size, ring) => <HermesMark state={state} size={size} ring={ring} />,
};

const VIEWS: TabOption<'chat' | 'terminal'>[] = [
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'terminal', label: 'Terminal', icon: SquareTerminal },
];

function HermesConversation({ install, container }: { install: string; container: string }) {
  const [session, setSessionState] = useState<string | null>(() => localStorage.getItem(CONVERSATION_KEY));
  const [sessions, setSessions] = useState<HermesSession[] | null>(() => peek(`hermes.sessions:${install}`));
  const [chat, setChat] = useState<ChatState>(emptyChat);
  const [running, setRunning] = useState(false);
  const [queue, setQueue] = useState<{ text: string; attachments: string[] }[]>([]);
  const [draft, setDraft] = useState('');
  const [focus, setFocus] = useState<Focus>(null);
  const [panel, setPanel] = useState(panelOpen);
  const [view, setView] = useState<'chat' | 'terminal'>('chat');
  const [model, setModel] = useState<{ provider: string; model: string; baseUrl: string } | null>(null);
  const files = useAttachments();
  const machine = useMachineName();
  const run = useRef<string | null>(null);
  // A conversation this chat started: its id arrives mid-turn, and its history is already on screen.
  const adopted = useRef<string | null>(null);

  function setSession(id: string | null) {
    setSessionState(id);
    if (id) localStorage.setItem(CONVERSATION_KEY, id);
    else localStorage.removeItem(CONVERSATION_KEY);
  }

  const loadSessions = useCallback(() => {
    void api.hermesSessions(install).then(
      (list) => setSessions(keep(`hermes.sessions:${install}`, list)),
      () => setSessions((s) => s ?? []),
    );
  }, [install]);
  useEffect(loadSessions, [loadSessions]);

  useEffect(() => {
    let live = true;
    api.hermesModel(install).then(
      (m) => live && setModel(m),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [install]);

  useEffect(() => {
    if (session === null) {
      setChat(emptyChat);
      return;
    }
    if (session === adopted.current) return;
    let live = true;
    setChat(emptyChat);
    api.hermesChatHistory(install, session).then(
      (events) => live && setChat(replayChat(events)),
      (e: unknown) => live && setChat(foldChat(emptyChat, { type: 'notice', text: errorMessage(e) })),
    );
    return () => {
      live = false;
    };
  }, [install, session]);

  const send = useCallback(
    (message: { text: string; attachments: string[] }, to: string | null) => {
      setRunning(true);
      const onEvent = (arrived: ChatEvent) => {
        const event = arrived.at === undefined ? { ...arrived, at: Date.now() } : arrived;
        setChat((c) => foldChat(c, event));
        if (event.type === 'ready' && event.conversation && event.conversation !== to) {
          adopted.current = event.conversation;
          setSession(event.conversation);
        }
        if (event.type === 'turnEnd') {
          setRunning(false);
          run.current = null;
          loadSessions();
        }
      };
      api.hermesChatSend(install, to, message.text, message.attachments, onEvent).then(
        (id) => {
          run.current = id;
        },
        (e: unknown) => {
          setRunning(false);
          setChat((c) => foldChat(c, { type: 'turnEnd', error: errorMessage(e) }));
        },
      );
    },
    [install, loadSessions],
  );

  // What is said while Hermes answers goes out after.
  useEffect(() => {
    const [next, ...rest] = queue;
    if (next === undefined || running) return;
    setQueue(rest);
    send(next, session);
  }, [queue, running, send, session]);

  function submit() {
    const message = { text: plainText(draft).trim(), attachments: files.attachments };
    if (!message.text && !message.attachments.length) return;
    setDraft('');
    files.clear();
    if (running) setQueue((q) => [...q, message]);
    else send(message, session);
  }

  function stop() {
    setQueue([]);
    const id = run.current;
    if (id) void optimistic({ call: () => api.hermesChatStop(install, id), error: 'Couldn’t stop Hermes' });
  }

  function newConversation() {
    if (running) return;
    adopted.current = null;
    setSession(null);
    setView('chat');
  }

  function togglePanel() {
    setPanel(!panel);
    localStorage.setItem(PANEL_KEY, panel ? 'closed' : 'open');
  }

  const current = sessions?.find((s) => s.id === session) ?? null;
  const state = chatState(chat.rows, running, false);
  const command = [
    'docker',
    'exec',
    '-it',
    '-u',
    'hermes',
    '-e',
    'HOME=/opt/data',
    '-e',
    'TERM=xterm-256color',
    '-e',
    'COLORTERM=truecolor',
    container,
    'hermes',
    'chat',
    ...(session ? ['--resume', session] : []),
  ];

  return (
    <div className="flex min-h-0 flex-1 animate-enter">
      <SidebarSlot>
        <SessionGrid
          title="Conversations"
          label="Hermes's conversations"
          layoutKey="ava.hermes.layout"
          count={sessions?.length ?? 0}
          loading={sessions === null}
          onNew={newConversation}
          newLabel="New conversation"
        >
          {(sessions ?? []).map((s) => (
            <SessionTile
              key={s.id}
              selected={s.id === session}
              onSelect={() => {
                if (running || s.id === session) return;
                adopted.current = null;
                setSession(s.id);
              }}
              mark={(size) => (
                <HermesMark
                  state={s.id === session && running ? 'working' : 'idle'}
                  size={size}
                  ring={s.id === session ? 'var(--ava-selected)' : 'var(--ava-glass-ring)'}
                />
              )}
              name={s.title || 'Untitled'}
              detail={[s.source, formatAgo(s.lastActivity)].filter(Boolean).join(' · ')}
              said={s.id === session && running ? { word: 'Working', tone: 'text-accent-text' } : null}
              title={[s.title || 'Untitled', s.source, formatAgo(s.lastActivity), `${s.messages} messages`].join(' · ')}
              menu={() => [
                { label: 'Open', onSelect: () => !running && setSession(s.id) },
                'separator',
                { label: 'Copy conversation id', onSelect: () => void navigator.clipboard.writeText(s.id) },
              ]}
            />
          ))}
        </SessionGrid>
      </SidebarSlot>
      {view === 'terminal' ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-2">
          <div className="flex h-11 shrink-0 items-center gap-2 pr-1.5 pl-2.5">
            <HermesMark state="idle" size={22} ring="var(--color-window)" />
            <span className="font-semibold">{current?.title || 'Hermes'}</span>
            <span className="flex-1" />
            <Tabs label="Show Hermes as" value="terminal" options={VIEWS} onChange={setView} />
          </div>
          <div className="flex min-h-0 flex-1 overflow-hidden rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]">
            <TerminalPane
              key={`${container}:${session ?? 'new'}`}
              projectId=""
              command={command}
              agent={null}
              dir={null}
              visible
              onTitle={() => {}}
            />
          </div>
        </div>
      ) : (
        <ChatThread
          who={HERMES}
          rows={chat.rows}
          queue={queue.map((m) => m.text || m.attachments.map(baseName).join(', '))}
          running={running}
          focus={focus}
          projectId=""
          files={files}
          empty={
            <div className="flex flex-col items-center gap-3 py-16 text-center">
              <HermesMark state="idle" size={48} ring="var(--color-window)" />
              <p className="text-muted">
                Ask Hermes about your projects: what moved, what is blocked, what to do next.
              </p>
            </div>
          }
          onOpenFile={() => {}}
          onAnswer={() => {}}
          onRestart={() => {}}
          onQuote={(quote) => setDraft(draft.trim() ? `${draft}\n\n${quote}\n\n` : `${quote}\n\n`)}
          bar={
            <>
              <HermesMark state={state} size={22} ring="var(--color-glass-ring)" />
              <span className="min-w-0 truncate font-semibold">
                {current ? current.title || 'Untitled' : 'New conversation'}
              </span>
              {current && (
                <span className="hidden h-[22px] shrink-0 items-center rounded-chip px-[7px] text-xs text-muted shadow-[inset_0_0_0_1px_var(--color-border-strong)] @[560px]/chat:inline-flex">
                  {current.source}
                </span>
              )}
              <span className="flex-1" />
              <Tabs label="Show Hermes as" value="chat" options={VIEWS} onChange={setView} />
              <IconButton
                label={panel ? 'Hide the side panel' : 'Show what Hermes did'}
                aria-pressed={panel}
                className={panel ? 'bg-active text-foreground' : ''}
                onClick={togglePanel}
              >
                <PanelRight />
              </IconButton>
            </>
          }
          composer={
            <ChatComposer
              projectId={null}
              agentName="Hermes"
              commands={null}
              draft={draft}
              onDraft={setDraft}
              onSubmit={submit}
              onStop={stop}
              running={running}
              stopped={false}
              files={files}
              model={
                <ModelPicker
                  models={null}
                  model={null}
                  fallback={model?.model || current?.model || null}
                  effort={null}
                  onModel={() => {}}
                  onEffort={() => {}}
                />
              }
              footer={
                <>
                  {machine && (
                    <FooterItem icon={Laptop} className="hidden shrink-0 @[560px]/composer:flex">
                      {machine}
                    </FooterItem>
                  )}
                  <FooterItem icon={Container} title="Hermes runs in this Docker container">
                    {container}
                  </FooterItem>
                  {model?.provider && (
                    <FooterItem icon={Cpu} title={model.baseUrl || undefined}>
                      {model.provider}
                    </FooterItem>
                  )}
                </>
              }
            />
          }
        />
      )}
      {view === 'chat' && (
        <ChatSidePanel
          shown={panel}
          rows={chat.rows}
          running={running}
          projectId=""
          workspace={null}
          task={null}
          project={null}
          cost={current?.cost ?? null}
          visible={panel}
          tabs={['activity']}
          costLabel="Cost"
          onJump={(id) => setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }))}
          onOpenFile={() => {}}
        />
      )}
    </div>
  );
}

const DASHBOARD = 'browser-hermes-webapp';

/**
 * Hermes's Webapp (its dashboard), edge to edge: no bar, AVA signs it in on its sign-in page. A container on the old
 * dashboard is moved to it first.
 */
export function HermesDashboard() {
  const { installs, install, container, reload } = useDockerHermes();
  const [busy, setBusy] = useState(false);
  const tries = useRef(0);
  const id = install?.id;
  useEffect(() => {
    if (!id) return;
    const stop = onBrowserEvent((event) => {
      if (event.label !== DASHBOARD || event.kind !== 'url' || event.loading) return;
      if (!new URL(event.url).pathname.startsWith('/login')) {
        tries.current = 0;
        return;
      }
      // Twice at most: a wrong password stays on the page rather than loop.
      if (tries.current >= 2) return;
      tries.current += 1;
      api
        .hermesDashboardSignIn(id, DASHBOARD)
        .catch((e: unknown) => notify.error('Couldn’t sign in to the dashboard', e, { id: 'hermes-sign-in' }));
    });
    return () => void stop.then((f) => f());
  }, [id]);
  if (!container || !install?.running) return <Missing installs={installs} install={install} what="its dashboard" />;
  if (install.webapp) {
    // On a plate like the rest: the page sits a pixel inside the plate's hairline, its corners rounded to match.
    return (
      <Full>
        <div className={`${PLATE} relative flex min-h-0 flex-1 p-px`}>
          <BrowserPane
            label={DASHBOARD}
            url={install.webapp}
            visible
            bare
            radius={11}
            onDescribe={() => {}}
            onNewTab={(next) => void openUrl(next)}
          />
        </div>
      </Full>
    );
  }
  return (
    <div className="grid flex-1 place-items-center p-10">
      <div className="flex max-w-md flex-col items-center gap-3 text-center">
        <p className="text-muted">
          {install.oldDashboard
            ? 'Hermes still runs its old dashboard, which it replaced by the Webapp. Setting it up for AVA moves it, on the same port.'
            : `Hermes’s dashboard is not published on this ${MACHINE}. Setting it up for AVA publishes its Webapp.`}
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void optimistic({
              call: () => api.hermesSetUp(install.id),
              commit: reload,
              error: 'Couldn’t set Hermes up',
            }).then(() => setBusy(false));
          }}
          className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
        >
          <Wrench className="size-3.5" /> {busy ? 'Setting Hermes up, it restarts…' : 'Set up for AVA'}
        </button>
      </div>
    </div>
  );
}

/** Hermes's logs as they are written: its agent, its gateway and its errors. */
export function HermesLogs() {
  const { installs, install, container } = useDockerHermes();
  const [round, setRound] = useState(0);
  if (!container || !install?.running) return <Missing installs={installs} install={install} what="its logs" />;
  return (
    <Full>
      <div className="flex items-center gap-2 text-[13px] text-muted">
        <span className="font-mono text-xs">agent.log · gateway.log · errors.log</span>
        <button
          type="button"
          onClick={() => setRound((r) => r + 1)}
          className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-hover hover:text-foreground"
        >
          <RotateCw className="size-3.5" /> Reload
        </button>
      </div>
      <div className="flex min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-panel">
        <TerminalPane
          key={`${container}:${round}`}
          projectId=""
          command={[
            'docker',
            'exec',
            container,
            'tail',
            '-n',
            '300',
            '-F',
            '/opt/data/logs/agent.log',
            '/opt/data/logs/gateway.log',
            '/opt/data/logs/errors.log',
          ]}
          agent={null}
          dir={null}
          visible
          onTitle={() => {}}
        />
      </div>
    </Full>
  );
}

/** What Hermes does on its own, on a schedule: its cron jobs, to pause, resume, run now, remove or add. */
export function HermesAutomations() {
  const { installs, install, container } = useDockerHermes();
  const id = install?.id ?? '';
  const [jobs, setJobs] = useState<HermesCronJob[] | null>(() => peek(`hermes.cron:${id}`));
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => {
    if (!id.startsWith('docker:')) return;
    void api.hermesCron(id).then(
      (list) => setJobs(keep(`hermes.cron:${id}`, list)),
      (e: unknown) => setError(errorMessage(e)),
    );
  }, [id]);
  useEffect(load, [load]);
  if (!container) return <Missing installs={installs} install={install} what="its automations" />;

  /** Pausing, resuming and removing show at once; a failure puts the job back and says why in a toast. */
  async function act(job: HermesCronJob, action: 'pause' | 'resume' | 'run' | 'remove') {
    if (action === 'remove' && !window.confirm(`Remove “${job.name || job.id}”?`)) return;
    const before = jobs;
    const change = (list: HermesCronJob[]) => {
      if (action === 'remove') return list.filter((j) => j.id !== job.id);
      if (action === 'run') return list;
      const paused = action === 'pause';
      return list.map((j) =>
        j.id === job.id ? { ...j, enabled: !paused, state: paused ? 'paused' : 'scheduled' } : j,
      );
    };
    await optimistic({
      apply: () => setJobs((list) => list && change(list)),
      call: () => api.hermesCronAction(id, job.id, action),
      commit: load,
      rollback: () => setJobs(before),
      error: `Couldn’t ${action} “${job.name || job.id}”`,
    });
  }

  return (
    <div className="@container min-h-0 flex-1 animate-enter overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-6 px-10 py-10">
        <header className="flex items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="text-xl font-semibold tracking-[-0.015em]">Automations</h1>
            <p className="text-muted">What Hermes does on its own, on a schedule, and where it sends the result.</p>
          </div>
          <button
            type="button"
            onClick={() => setAdding((a) => !a)}
            className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-medium text-on-accent hover:bg-accent-hover"
          >
            <Plus className="size-3.5" /> New automation
          </button>
        </header>
        {adding && (
          <NewAutomation
            install={id}
            onDone={() => {
              setAdding(false);
              load();
            }}
          />
        )}
        {error && <p className="text-danger">{error}</p>}
        {!jobs && <SkeletonList rows={3} label="Reading Hermes's automations" />}
        {jobs?.length === 0 && <p className="text-muted">No automation yet.</p>}
        <ul className="flex flex-col gap-3">
          {jobs?.map((job) => (
            <li key={job.id} className="flex flex-col gap-2 rounded-xl border border-border bg-panel/60 p-4">
              <div className="flex items-center gap-2">
                <span
                  className={`size-1.5 rounded-full ${job.enabled && job.state !== 'paused' ? 'bg-success' : 'bg-faint'}`}
                />
                <span className="font-medium">{job.name || job.id}</span>
                <span className="font-mono text-xs text-faint">{job.schedule}</span>
                <span className="ml-auto flex items-center gap-1">
                  <IconAction label="Run now" onClick={() => void act(job, 'run')}>
                    <Play className="size-3.5" />
                  </IconAction>
                  {job.enabled && job.state !== 'paused' ? (
                    <IconAction label="Pause" onClick={() => void act(job, 'pause')}>
                      <Pause className="size-3.5" />
                    </IconAction>
                  ) : (
                    <IconAction label="Resume" onClick={() => void act(job, 'resume')}>
                      <RotateCw className="size-3.5" />
                    </IconAction>
                  )}
                  <IconAction label="Remove" onClick={() => void act(job, 'remove')}>
                    <Trash2 className="size-3.5" />
                  </IconAction>
                </span>
              </div>
              <p className="line-clamp-3 text-[13px] text-muted">{job.prompt}</p>
              <p className="flex flex-wrap gap-x-3 text-xs text-faint">
                <span>to {job.deliver || 'local'}</span>
                {job.nextRun && <span>next {new Date(job.nextRun).toLocaleString()}</span>}
                <span>
                  {job.lastRun
                    ? `last ${formatAgo(Date.parse(job.lastRun) / 1000)}${job.lastStatus ? ` · ${job.lastStatus}` : ''}`
                    : 'never run'}
                </span>
                {job.skills.length > 0 && <span>skills {job.skills.join(', ')}</span>}
              </p>
              {job.lastError && <p className="text-xs text-danger">{job.lastError}</p>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function IconAction({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid size-7 place-items-center rounded-md text-muted hover:bg-hover hover:text-foreground"
    >
      {children}
    </button>
  );
}

const DELIVERIES = ['local', 'telegram', 'discord'];

function NewAutomation({ install, onDone }: { install: string; onDone: () => void }) {
  const [name, setName] = useState('');
  const [schedule, setSchedule] = useState('');
  const [prompt, setPrompt] = useState('');
  const [deliver, setDeliver] = useState('local');
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    await optimistic({
      call: () => api.hermesCronCreate(install, name, schedule, prompt, deliver),
      commit: onDone,
      error: 'Couldn’t add the automation',
    });
    setBusy(false);
  }
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-panel/60 p-4">
      <div className="grid gap-2 @xl:grid-cols-3">
        <Input
          aria-label="Name"
          placeholder="Name, e.g. Morning brief"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Input
          aria-label="When"
          placeholder="When: 0 8 * * 1-5, every 2h, 30m"
          value={schedule}
          onChange={(e) => setSchedule(e.target.value)}
          className="font-mono text-xs"
        />
        <select
          aria-label="Send the result to"
          value={deliver}
          onChange={(e) => setDeliver(e.target.value)}
          className="h-8 rounded-md border border-border bg-panel px-2 text-[13px]"
        >
          {DELIVERIES.map((d) => (
            <option key={d} value={d}>
              {d === 'local' ? 'Keep it in Hermes' : `Send to ${d}`}
            </option>
          ))}
        </select>
      </div>
      <div className="min-h-24 rounded-md border border-border px-3 py-2">
        <MarkdownEditor
          label="What Hermes does"
          placeholder="What Hermes does each time: self-contained, it starts from scratch."
          value=""
          onChange={setPrompt}
        />
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={busy || !schedule.trim() || !prompt.trim()}
          onClick={() => void create()}
          className="h-8 rounded-md bg-accent px-3 text-[13px] font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
        >
          {busy ? 'Scheduling…' : 'Schedule'}
        </button>
      </div>
    </section>
  );
}
