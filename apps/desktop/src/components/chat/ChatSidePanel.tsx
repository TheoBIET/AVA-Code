import { CheckIcon, CircleDashedIcon, CircleNotchIcon } from '@getnothing/icons';
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { api, type ChatProcess, type Project } from '@/lib/api';
import type { ChatRow } from '@/lib/chatRows';
import { baseName, formatBytes } from '@/lib/format';
import { foregroundInterval } from '@/lib/interval';
import { native } from '@/lib/native';
import { keyOf } from '@/lib/tasks';

import { FileIcon } from '../FileExplorer';
import { type TabOption, Tabs } from '../Tabs';
import { TerminalPane } from '../TerminalPane';
import { formatElapsed, type ToolRow, toolKind } from './ChatRows';

const MIN_WIDTH = 260;
const MAX_WIDTH = 640;
const WIDTH = 312;

type Tab = 'activity' | 'changes' | 'terminal';

const savedTab = (): Tab => {
  const saved = localStorage.getItem('ava.chat.tab');
  return saved === 'changes' || saved === 'terminal' ? saved : 'activity';
};

/** A task's checklist, from its Markdown: `- [x] done` and `- [ ] to do`. */
function checklistItems(description: string): { done: boolean; text: string }[] {
  return description.split('\n').flatMap((line) => {
    const item = /^\s*[-*+] \[( |x|X)\] (.+)$/.exec(line);
    return item ? [{ done: item[1] !== ' ', text: item[2] ?? '' }] : [];
  });
}

/** `code` in an item, in the mono face. */
function withCode(text: string): ReactNode[] {
  return text.split(/(`[^`]+`)/).map((part, i) =>
    part.startsWith('`') && part.endsWith('`') && part.length > 1 ? (
      // oxlint-disable-next-line react/no-array-index-key -- the parts of one line, never reordered.
      <code key={i} className="font-mono text-[11.5px]">
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );
}

/**
 * Beside a chat, on a plate: Activity (the session's task and its checklist, every tool call of the conversation,
 * newest first, a click shows it in the chat, the processes the agent runs, live, and what the conversation used),
 * Changes (the files the agent edited) and a Terminal in the chat's folder. Toggled from the chat's bar; dragged to
 * resize.
 */
export function ChatSidePanel({
  shown,
  rows,
  process,
  running,
  projectId,
  workspace,
  task,
  project,
  cost,
  visible,
  onJump,
  onOpenFile,
  tabs: only = ['activity', 'changes', 'terminal'],
  costLabel = 'Last turn',
}: {
  /** Hidden, it stays mounted: its terminal keeps running. */
  shown: boolean;
  rows: ChatRow[];
  /** The agent's process (from `chatOpen`), null while it is not running; undefined for a chat with none to show. */
  process?: number | null;
  running: boolean;
  projectId: string;
  workspace: string | null;
  /** The task of the session the chat runs in, when it has one. */
  task: Project['tasks'][number] | null;
  project: Project | null;
  /** The last turn's cost, when the agent says. */
  cost: number | null;
  visible: boolean;
  onJump: (tool: string) => void;
  onOpenFile: (path: string) => void;
  /** The tabs it has: Home's chat has no changes. */
  tabs?: Tab[];
  /** What `cost` is the cost of: the last turn, or the whole conversation. */
  costLabel?: string;
}) {
  const [width, setWidth] = useState(() => Number(localStorage.getItem('ava.chat.panelWidth')) || WIDTH);
  const [saved, setTabState] = useState<Tab>(savedTab);
  const tab = only.includes(saved) ? saved : 'activity';
  // The terminal keeps its shell once opened, whichever tab shows.
  const [terminal, setTerminal] = useState(tab === 'terminal');
  if (tab === 'terminal' && !terminal) setTerminal(true);
  const tools = useMemo(() => rows.filter((r): r is ToolRow => r.kind === 'tool').reverse(), [rows]);
  // The files the agent wrote, newest first, each once.
  const changes = useMemo(() => {
    const seen = new Map<string, number>();
    for (const tool of tools) {
      if (toolKind(tool.name).id !== 'edit' || !tool.summary || tool.status === 'failed') continue;
      seen.set(tool.summary, (seen.get(tool.summary) ?? 0) + 1);
    }
    return [...seen.entries()].map(([path, edits]) => ({ path, edits }));
  }, [tools]);

  function setTab(next: Tab) {
    setTabState(next);
    localStorage.setItem('ava.chat.tab', next);
  }

  function resize(event: ReactPointerEvent<HTMLDivElement>) {
    const startX = event.clientX;
    const startWidth = width;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const onMove = (e: PointerEvent) => {
      const next = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, startWidth + startX - e.clientX));
      setWidth(next);
      localStorage.setItem('ava.chat.panelWidth', String(next));
    };
    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
  }

  const tabs: TabOption<Tab>[] = [
    { id: 'activity' as const, label: 'Activity' },
    { id: 'changes' as const, label: changes.length ? `Changes ${changes.length}` : 'Changes' },
    { id: 'terminal' as const, label: 'Terminal' },
  ].filter((t) => only.includes(t.id));
  const started = rows.find((r) => 'at' in r && r.at !== undefined);
  const startedAt = started && 'at' in started ? started.at : undefined;

  return (
    <aside
      aria-label="Chat details"
      style={{ width }}
      className={`relative my-2 mr-2 min-h-0 max-w-[45%] shrink-0 flex-col rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)] ${shown ? 'flex' : 'hidden'}`}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the chat's side panel"
        onPointerDown={resize}
        onDoubleClick={() => {
          setWidth(WIDTH);
          localStorage.removeItem('ava.chat.panelWidth');
        }}
        className="absolute inset-y-3 -left-1.5 z-10 w-2 cursor-col-resize rounded-full hover:bg-accent/30"
      />
      {tabs.length > 1 ? (
        <div className="shrink-0 px-2 pt-2 pb-1">
          <Tabs
            label="Chat details"
            value={tab}
            options={tabs}
            onChange={setTab}
            className="[&>button]:flex-1 [&>button]:justify-center"
          />
        </div>
      ) : (
        <h2 className="shrink-0 px-3.5 pt-3.5 pb-0.5 text-[13px] font-semibold">Activity</h2>
      )}
      {tab === 'activity' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {task && project && (
            <Section
              title="Task"
              aside={
                <span className="rounded-chip bg-accent-soft px-1.5 text-[11.5px] leading-5 text-accent-text">
                  {keyOf(project, task)}
                </span>
              }
            >
              <p className="mb-2 font-medium">{task.title}</p>
              {checklistItems(task.description).length > 0 && (
                <ul className="flex flex-col gap-1.5 text-[12.5px] text-muted">
                  {checklistItems(task.description).map((item, i) => (
                    // oxlint-disable-next-line react/no-array-index-key -- the checklist's lines, in their order.
                    <li key={i} className={`flex items-start gap-2 ${item.done ? 'text-foreground' : ''}`}>
                      {item.done ? (
                        <CheckIcon className="mt-[3px] size-3 shrink-0 text-success" title="Done" />
                      ) : (
                        <CircleDashedIcon className="mt-[3px] size-3 shrink-0 text-faint" title="To do" />
                      )}
                      <span className="min-w-0">{withCode(item.text)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          )}
          <Section title="Tool calls" count={tools.length}>
            <ToolList tools={tools} onJump={onJump} />
          </Section>
          {process !== undefined && (
            <Section title="Processes">
              <Processes process={process} running={running} live={visible} />
            </Section>
          )}
          <div className="mt-auto grid shrink-0 grid-cols-3 gap-2 px-3.5 py-3 shadow-[0_-1px_0_var(--color-border)]">
            <Figure label="Tool calls" value={String(tools.length)} />
            <Figure label={costLabel} value={cost === null ? '—' : `$${cost.toFixed(2)}`} />
            <Figure label="Time" value={startedAt === undefined ? '—' : formatElapsed(Date.now() - startedAt)} />
          </div>
        </div>
      )}
      {tab === 'changes' && (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-1">
          {changes.length === 0 ? (
            <p className="px-1.5 py-2 text-[12.5px] text-muted">No file changed in this chat yet.</p>
          ) : (
            <ul className="flex flex-col">
              {changes.map((change) => (
                <li key={change.path}>
                  <button
                    type="button"
                    onClick={() => onOpenFile(change.path)}
                    title={`Open ${change.path}`}
                    className="flex h-8 w-full cursor-default items-center gap-2 rounded-[7px] px-1.5 text-left text-[12.5px] hover:bg-hover"
                  >
                    <FileIcon name={baseName(change.path)} className="size-4 shrink-0" />
                    <span className="shrink-0">{baseName(change.path)}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-faint" dir="rtl">
                      {/* Its own direction kept: an absolute path's first slash stays first. */}
                      <bdi>{change.path.split('/').slice(0, -1).join('/')}</bdi>
                    </span>
                    {change.edits > 1 && <span className="num shrink-0 text-[11.5px] text-faint">×{change.edits}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {terminal && (
        <div
          className={`min-h-0 flex-1 flex-col overflow-hidden rounded-b-plate ${tab === 'terminal' ? 'flex' : 'hidden'}`}
        >
          <TerminalPane
            projectId={projectId}
            command={null}
            agent={null}
            dir={workspace}
            visible={visible && tab === 'terminal'}
            onTitle={() => {}}
            onOpenFile={(path) => onOpenFile(path)}
          />
        </div>
      )}
    </aside>
  );
}

/** A part of the Activity tab, under a hairline: its title and count, then its body. */
function Section({
  title,
  count = null,
  aside = null,
  children,
}: {
  title: string;
  count?: number | null;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="shrink-0 px-3.5 py-3 [&+&]:shadow-[0_-1px_0_var(--color-border)]">
      <h3 className="mb-2 flex items-center justify-between text-xs font-medium text-muted">
        {title}
        {count !== null && <span className="num font-normal text-faint">{count}</span>}
        {aside}
      </h3>
      {children}
    </section>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="text-[11.5px] text-faint">{label}</span>
      <span className="num truncate font-semibold">{value}</span>
    </div>
  );
}

function ToolList({ tools, onJump }: { tools: ToolRow[]; onJump: (id: string) => void }) {
  const runningCount = tools.filter((t) => t.status === 'running').length;
  const [now, setNow] = useState(() => Date.now());
  // Running calls count their time.
  useEffect(() => {
    if (runningCount === 0) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [runningCount]);
  // In the order they ran, the newest at the bottom: kept in view as calls arrive, unless the user scrolled up.
  const calls = useMemo(() => [...tools].reverse(), [tools]);
  const list = useRef<HTMLUListElement>(null);
  const pinned = useRef(true);
  const newest = calls.at(-1)?.id;
  useLayoutEffect(() => {
    const el = list.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [newest, calls.length]);
  if (tools.length === 0) return <p className="text-[12.5px] text-muted">No tool called yet.</p>;
  // Capped, with a scrollbar of its own, so a long session leaves the task, processes and figures in view.
  return (
    <ul
      ref={list}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
      }}
      className="-mx-2 flex max-h-[min(320px,40vh)] flex-col overflow-y-auto overscroll-contain"
    >
      {calls.map((tool) => {
        const end = tool.ended ?? (tool.status === 'running' ? now : undefined);
        const kind = toolKind(tool.name);
        const Icon = kind.icon;
        const live = tool.status === 'running';
        return (
          <li key={tool.id}>
            <button
              type="button"
              onClick={() => onJump(tool.id)}
              title={tool.summary || tool.name}
              className={`grid h-7 w-full cursor-default grid-cols-[14px_44px_1fr_auto] items-center gap-2 rounded-[7px] px-2 text-left text-xs ${
                live ? 'bg-accent-soft text-foreground' : 'text-muted hover:bg-hover'
              }`}
            >
              {live ? (
                <CircleNotchIcon className="size-3.5 animate-spin text-accent-text" title="Running" />
              ) : (
                <Icon
                  className={`size-3.5 ${tool.status === 'failed' ? 'text-danger' : ''}`}
                  title={tool.status === 'failed' ? 'Failed' : undefined}
                />
              )}
              <span className="truncate">{kind.verb}</span>
              <span className="truncate font-mono text-[11.5px] text-foreground">{tool.summary || tool.name}</span>
              <span className="num text-[11px] text-faint">
                {tool.at !== undefined && end !== undefined ? formatElapsed(end - tool.at) : ''}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The agent's process tree, read every 2 s while it shows. */
function Processes({ process, running, live }: { process: number | null; running: boolean; live: boolean }) {
  const [list, setList] = useState<ChatProcess[] | null>(null);
  const [failed, setFailed] = useState(false);
  // In the browser demo there is no process: the sample backend answers anyway.
  const id = native ? process : 0;
  useEffect(() => {
    if (!live || id === null) return;
    let alive = true;
    const read = () =>
      api.chatProcesses(id).then(
        (next) => {
          if (!alive) return;
          setList(next);
          setFailed(false);
        },
        () => alive && setFailed(true),
      );
    void read();
    const stop = foregroundInterval(() => void read(), 2000);
    return () => {
      alive = false;
      stop();
    };
  }, [live, id]);

  if (id === null || failed) return <p className="text-[12.5px] text-muted">The agent is not running.</p>;
  if (list === null) return <p className="text-[12.5px] text-muted">Reading the processes…</p>;
  if (list.length === 0)
    return <p className="text-[12.5px] text-muted">{running ? 'Nothing running.' : 'The agent is idle.'}</p>;
  return (
    <ul className="-mx-2 flex flex-col text-xs">
      {list.map((p) => (
        <li
          key={p.pid}
          title={`${p.command}\nPID ${p.pid}, running for ${formatElapsed(p.elapsed * 1000)}`}
          className="flex h-7 items-center gap-2 rounded-[7px] px-2 hover:bg-hover"
          style={{ paddingLeft: 8 + p.depth * 10 }}
        >
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
          <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{commandName(p.command)}</span>
          <span className={`num shrink-0 ${p.cpu >= 50 ? 'text-warning' : 'text-faint'}`}>
            {p.cpu < 10 ? p.cpu.toFixed(1) : Math.round(p.cpu)}%
          </span>
          <span className="num w-14 shrink-0 text-right text-faint">{formatBytes(p.memory)}</span>
        </li>
      ))}
    </ul>
  );
}

/** A command line without its program's folder: `/usr/local/bin/node x.js` reads `node x.js`. */
function commandName(command: string): string {
  const [program = '', ...rest] = command.split(' ');
  return [program.split('/').pop() ?? program, ...rest].join(' ');
}
