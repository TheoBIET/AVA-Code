import { ChevronRight, X } from 'lucide-react';
import { type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useMemo, useState } from 'react';

import { api, type ChatProcess } from '@/lib/api';
import type { ChatRow } from '@/lib/chatRows';
import { formatBytes } from '@/lib/format';
import { native } from '@/lib/native';

import { TerminalPane } from '../TerminalPane';
import { IconButton } from '../ui';
import { formatElapsed, StatusIcon, type ToolRow } from './ChatRows';

const MIN_WIDTH = 240;
const MAX_WIDTH = 640;
const WIDTH = 320;

type Section = 'tools' | 'processes' | 'terminal';

function savedSections(): Record<Section, boolean> {
  const sections = { tools: true, processes: true, terminal: false };
  try {
    const saved: unknown = JSON.parse(localStorage.getItem('ava.chat.sections') ?? '{}');
    if (typeof saved !== 'object' || saved === null) return sections;
    for (const key of ['tools', 'processes', 'terminal'] as const) {
      const value: unknown = Reflect.get(saved, key);
      if (typeof value === 'boolean') sections[key] = value;
    }
  } catch {
    // A broken value: the defaults.
  }
  return sections;
}

/**
 * Beside a chat: every tool call of the conversation (newest first, a click shows it in the chat), the processes the
 * agent runs, live, and a terminal in the chat's folder. Toggled from the chat's header; dragged to resize.
 */
export function ChatSidePanel({
  shown,
  rows,
  process,
  running,
  projectId,
  workspace,
  visible,
  onJump,
  onOpenFile,
  onClose,
}: {
  /** Hidden, it stays mounted: its terminal keeps running. */
  shown: boolean;
  rows: ChatRow[];
  /** The agent's process (from `chatOpen`), null while it is not running. */
  process: number | null;
  running: boolean;
  projectId: string;
  workspace: string | null;
  visible: boolean;
  onJump: (tool: string) => void;
  onOpenFile: (path: string) => void;
  onClose: () => void;
}) {
  const [width, setWidth] = useState(() => Number(localStorage.getItem('ava.chat.panelWidth')) || WIDTH);
  const [open, setOpen] = useState(savedSections);
  const tools = useMemo(() => rows.filter((r): r is ToolRow => r.kind === 'tool').reverse(), [rows]);

  function toggle(section: Section) {
    const next = { ...open, [section]: !open[section] };
    setOpen(next);
    localStorage.setItem('ava.chat.sections', JSON.stringify(next));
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

  return (
    <aside
      aria-label="Chat details"
      style={{ width }}
      className={`relative min-h-0 max-w-[45%] shrink-0 flex-col border-l border-border bg-window ${shown ? 'flex' : 'hidden'}`}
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
        className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-accent/30"
      />
      <Part
        title="Tools"
        count={tools.length || null}
        open={open.tools}
        onToggle={() => toggle('tools')}
        action={
          <IconButton label="Hide the panel" size="sm" onClick={onClose}>
            <X className="size-3.5" />
          </IconButton>
        }
      >
        <ToolList tools={tools} onJump={onJump} />
      </Part>
      <Part title="Processes" open={open.processes} onToggle={() => toggle('processes')}>
        <Processes process={process} running={running} live={visible && open.processes} />
      </Part>
      <Part title="Terminal" open={open.terminal} onToggle={() => toggle('terminal')} last keep>
        <div className="flex min-h-0 flex-1 flex-col bg-panel">
          <TerminalPane
            projectId={projectId}
            command={null}
            agent={null}
            dir={workspace}
            visible={visible && open.terminal}
            onTitle={() => {}}
            onOpenFile={(path) => onOpenFile(path)}
          />
        </div>
      </Part>
    </aside>
  );
}

/** A section of the panel: a header that folds it, and its body sharing the height with the other open ones. */
function Part({
  title,
  count = null,
  open,
  onToggle,
  action,
  last = false,
  keep = false,
  children,
}: {
  title: string;
  count?: number | null;
  open: boolean;
  onToggle: () => void;
  action?: ReactNode;
  last?: boolean;
  /** Stays mounted once opened (a terminal keeps its shell while folded). */
  keep?: boolean;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  const mounted = open || (keep && opened);
  return (
    <section
      className={`flex min-h-0 flex-col ${open ? 'flex-1 basis-0' : ''} ${last && !open ? '' : 'border-b border-border'}`}
    >
      <div className="flex h-8 shrink-0 items-center gap-1 pr-1.5 pl-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex h-6 min-w-0 flex-1 cursor-default items-center gap-1.5 rounded px-1 text-[12px] font-medium text-foreground hover:bg-hover"
        >
          <ChevronRight className={`size-3.5 shrink-0 text-muted transition-transform ${open ? 'rotate-90' : ''}`} />
          {title}
          {count !== null && <span className="font-normal text-muted tabular-nums">{count}</span>}
        </button>
        {action}
      </div>
      {mounted && (
        <div className={`min-h-0 flex-1 flex-col overflow-y-auto ${open ? 'flex' : 'hidden'}`}>{children}</div>
      )}
    </section>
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
  if (tools.length === 0) return <p className="px-3 py-2 text-[12px] text-muted">No tool called yet.</p>;
  return (
    <ul className="px-1 pb-1">
      {tools.map((tool) => {
        const end = tool.ended ?? (tool.status === 'running' ? now : undefined);
        return (
          <li key={tool.id}>
            <button
              type="button"
              onClick={() => onJump(tool.id)}
              title={tool.summary || tool.name}
              className="flex h-7 w-full cursor-default items-center gap-2 rounded-md px-2 text-left text-[12px] hover:bg-hover"
            >
              <StatusIcon status={tool.status} />
              <span className="shrink-0 font-medium text-foreground">{tool.name}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted">{tool.summary}</span>
              {tool.at !== undefined && end !== undefined && (
                <span className="shrink-0 text-[11px] text-muted tabular-nums">{formatElapsed(end - tool.at)}</span>
              )}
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
    const timer = window.setInterval(() => void read(), 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [live, id]);

  if (id === null || failed) return <p className="px-3 py-2 text-[12px] text-muted">The agent is not running.</p>;
  if (list === null) return <p className="px-3 py-2 text-[12px] text-muted">Reading the processes…</p>;
  return (
    <table className="w-full table-fixed text-[12px]">
      <thead className="sticky top-0 bg-window text-left text-[11px] text-muted">
        <tr>
          <th className="w-14 py-1 pl-3 font-normal">PID</th>
          <th className="py-1 font-normal">Command</th>
          <th className="w-12 py-1 text-right font-normal">CPU</th>
          <th className="w-16 py-1 pr-3 text-right font-normal">Memory</th>
        </tr>
      </thead>
      <tbody>
        {list.map((p) => (
          <tr
            key={p.pid}
            className="hover:bg-hover"
            title={`${p.command}\nRunning for ${formatElapsed(p.elapsed * 1000)}`}
          >
            <td className="py-1 pl-3 font-mono text-[11px] text-muted tabular-nums">{p.pid}</td>
            <td className="truncate py-1 font-mono text-[11px]" style={{ paddingLeft: p.depth * 10 }}>
              {commandName(p.command)}
            </td>
            <td className={`py-1 text-right tabular-nums ${p.cpu >= 50 ? 'text-warning' : 'text-muted'}`}>
              {p.cpu < 10 ? p.cpu.toFixed(1) : Math.round(p.cpu)}%
            </td>
            <td className="py-1 pr-3 text-right text-muted tabular-nums">{formatBytes(p.memory)}</td>
          </tr>
        ))}
        {list.length === 0 && (
          <tr>
            <td colSpan={4} className="px-3 py-2 text-muted">
              {running ? 'Nothing running.' : 'The agent is idle.'}
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

/** A command line without its program's folder: `/usr/local/bin/node x.js` reads `node x.js`. */
function commandName(command: string): string {
  const [program = '', ...rest] = command.split(' ');
  return [program.split('/').pop() ?? program, ...rest].join(' ');
}
