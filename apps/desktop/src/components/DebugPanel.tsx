import {
  ArrowArcRightIcon,
  ArrowCounterClockwiseIcon,
  ArrowLineDownIcon,
  ArrowLineUpIcon,
  CaretRightIcon,
  CircleNotchIcon,
  DownloadSimpleIcon,
  ListDashesIcon,
  PauseIcon,
  PlayIcon,
  PlugsIcon,
  PlusIcon,
  ProhibitIcon,
  SquareIcon,
  TerminalWindowIcon,
  WarningOctagonIcon,
  XIcon,
} from '@getnothing/icons';
import { type ReactNode, useEffect, useMemo, useState } from 'react';

import {
  type Breakpoint,
  type DebugAdapterId,
  type DebugAdapterStatus,
  type DebugConfig,
  type DebugConfigurations,
  type Project,
  api,
  errorMessage,
} from '@/lib/api';
import { type CommandId, commandShortcut } from '@/lib/commands';
import {
  type DebugSession,
  type Scope,
  type StackFrame,
  type StoppedException,
  type Variable,
  addWatch,
  canSetVariables,
  changeAllBreakpoints,
  framePath,
  loadBreakpoints,
  loadChildren,
  loadFrames,
  loadWatches,
  putBreakpoint,
  removeBreakpoint,
  removeWatch,
  restartDebugging,
  selectFrame,
  setExceptionFilters,
  setVariable,
  showConsole,
  startDebugging,
  step,
  stopDebugging,
  useDebug,
  useDebugPart,
  verifiedOf,
} from '@/lib/debug';
import { usePickRequest } from '@/lib/debugAttach';
import { type ExceptionGroup, exceptionGroups } from '@/lib/debugExceptions';
import { baseName } from '@/lib/format';

import { FileIcon } from './FileExplorer';
import { SideSection, useSectionOpen } from './GitHistory';
import { ProcessPicker } from './ProcessPicker';
import { IconButton } from './ui';

const label = (text: string, id: CommandId) => {
  const keys = commandShortcut(id);
  return keys ? `${text} (${keys})` : text;
};

/** The configuration last started in a project, by name. */
const chosenKey = (projectId: string) => `ava.debug.config.${projectId}`;

/** What F5 starts: the configuration picked in the Run and Debug view, else the first one. */
export async function defaultConfiguration(
  projectId: string,
  file: string | null,
): Promise<{ config: DebugConfig | null; all: DebugConfigurations }> {
  const all = await api.dapConfigurations(projectId, file);
  const saved = localStorage.getItem(chosenKey(projectId));
  const config = all.configs.find((c) => c.name === saved && c.adapter) ?? all.configs.find((c) => c.adapter) ?? null;
  return { config, all };
}

/** The adapters a configuration runs on: several for a compound one. */
function adaptersOf(config: DebugConfig, all: DebugConfig[]): DebugAdapterId[] {
  const names: unknown[] = Array.isArray(config.config.configurations) ? config.config.configurations : [];
  const members = config.request === 'compound' ? all.filter((c) => names.includes(c.name)) : [config];
  return [...new Set(members.flatMap((c) => c.adapter ?? []))];
}

/**
 * Run and Debug, in the explorer: the configurations (launch.json's, or AVA's own) and Start; while debugging, the
 * toolbar, Variables, Watch, Call stack; the breakpoints always. Adapters that are missing are installed from here.
 */
export function DebugPanel({
  project,
  activeFile,
  onOpenFile,
}: {
  project: Project;
  activeFile: string | null;
  onOpenFile: (path: string, line?: number) => void;
}) {
  const debug = useDebug();
  const [configs, setConfigs] = useState<DebugConfigurations | null>(null);
  const [adapters, setAdapters] = useState<DebugAdapterStatus[]>([]);
  const [chosen, setChosen] = useState<string | null>(() => localStorage.getItem(chosenKey(project.id)));
  const [installing, setInstalling] = useState<{ id: string; step: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [variablesOpen, toggleVariables] = useSectionOpen('ava.debug.variables', true);
  const [watchOpen, toggleWatch] = useSectionOpen('ava.debug.watch', true);
  const [stackOpen, toggleStack] = useSectionOpen('ava.debug.stack', true);
  const [breakpointsOpen, toggleBreakpoints] = useSectionOpen('ava.debug.breakpoints', true);

  useEffect(() => {
    void loadBreakpoints(project.id);
    loadWatches(project.id);
  }, [project.id]);

  useEffect(() => {
    let live = true;
    api
      .dapConfigurations(project.id, activeFile)
      .then((c) => live && setConfigs(c))
      .catch((e: unknown) => live && setProblem(errorMessage(e)));
    api
      .dapAdapters()
      .then((a) => live && setAdapters(a))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [project.id, project.workspace, activeFile]);

  const config = configs?.configs.find((c) => c.name === chosen) ?? configs?.configs.find((c) => c.adapter) ?? null;
  const mine = debug.projectId === project.id;
  // What failed to start may not be the configuration picked: a test's adapter is offered too.
  const failed = mine && debug.error ? adapters.find((a) => a.id === debug.config?.adapter && !a.installed) : undefined;
  const chosenAdapters = config ? adaptersOf(config, configs?.configs ?? []) : [];
  const absent = adapters.find((a) => chosenAdapters.includes(a.id) && !a.installed) ?? null;
  const missing = failed ?? absent;
  const pick = usePickRequest();
  const active = mine && debug.status !== 'idle';
  const stopped = mine && debug.status === 'stopped';

  async function install(target: DebugAdapterStatus) {
    setInstalling({ id: target.id, step: 'Starting…' });
    setProblem(null);
    try {
      await api.dapInstall(target.id, (stepText) => setInstalling({ id: target.id, step: stepText }));
      setAdapters(await api.dapAdapters());
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setInstalling(null);
    }
  }

  function start() {
    if (!config) return;
    localStorage.setItem(chosenKey(project.id), config.name);
    void startDebugging(project.id, config, activeFile);
  }

  const breakpoints = debug.breakpoints[project.id] ?? [];
  const sessions = mine ? Object.values(debug.sessions) : [];
  const running = sessions.map((s) => s.adapter);
  const exceptions = exceptionGroups(
    running.length > 0 ? running : chosenAdapters,
    adapters,
    sessions,
    debug.exceptionFilters[project.id] ?? {},
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-debug-panel>
      {pick?.projectId === project.id && <ProcessPicker request={pick} />}
      <div className="flex items-center gap-1 px-2 pb-1.5">
        {active ? (
          <Toolbar
            stopped={stopped}
            starting={debug.status === 'starting'}
            attached={sessions.length > 0 && sessions.every((s) => s.attached)}
          />
        ) : (
          <>
            <select
              aria-label="Debug configuration"
              value={config?.name ?? ''}
              onChange={(e) => setChosen(e.target.value)}
              disabled={!configs || configs.configs.length === 0}
              className="h-7 min-w-0 flex-1 rounded-control border border-border-strong bg-panel px-1.5 text-xs outline-none focus:border-accent disabled:opacity-50"
            >
              {!configs && <option>Reading configurations…</option>}
              {configs?.configs.length === 0 && <option>No configuration</option>}
              {configs?.configs.map((c) => (
                <option key={`${c.source}:${c.name}`} value={c.name} disabled={!c.adapter}>
                  {c.name}
                  {c.source === 'generated' ? ' (AVA)' : ''}
                </option>
              ))}
            </select>
            <IconButton
              label={label('Start debugging', 'debug.start')}
              size="sm"
              disabled={!config?.adapter || Boolean(absent)}
              onClick={start}
            >
              <PlayIcon className="size-3.5 text-success" />
            </IconButton>
          </>
        )}
        <IconButton
          label={label('Debug console', 'debug.console')}
          size="sm"
          onClick={() => showConsole(!debug.consoleOpen)}
        >
          <TerminalWindowIcon className="size-3.5" />
        </IconButton>
      </div>

      {!active && (
        <div className="px-3.5 pb-1.5 text-[11px] leading-[15px] text-faint">
          {configs && !configs.launchJson && configs.configs.length > 0 && (
            <p>No .vscode/launch.json: AVA made these from the open file and the project.</p>
          )}
          {configs && configs.configs.length === 0 && (
            <p>
              No .vscode/launch.json here. Open a JavaScript, TypeScript or Python file, or a Cargo project, and AVA
              offers a configuration.
            </p>
          )}
          {configs?.notes.map((note) => (
            <p key={note} className="mt-1">
              {note}
            </p>
          ))}
        </div>
      )}

      {missing && !active && (
        <div className="mx-2 mb-2 rounded-control bg-plate-2 px-2.5 py-2 text-xs">
          <p className="text-foreground">{missing.name} is not installed.</p>
          <p className="mt-0.5 text-[11px] text-faint">{missing.plan.blocked ?? missing.plan.how}</p>
          {!missing.plan.blocked && (
            <button
              type="button"
              disabled={Boolean(installing)}
              onClick={() => void install(missing)}
              className="mt-1.5 inline-flex h-6 items-center gap-1 rounded-control px-1.5 text-xs font-medium text-accent-text hover:bg-hover disabled:opacity-60"
            >
              {installing?.id === missing.id ? (
                <CircleNotchIcon className="size-3.5 animate-spin" />
              ) : (
                <DownloadSimpleIcon className="size-3.5" />
              )}
              {installing?.id === missing.id ? installing.step : `Install ${missing.name}`}
            </button>
          )}
        </div>
      )}
      {(problem || (mine && debug.error && !active)) && (
        <p className="px-3.5 pb-1.5 text-[11px] leading-[15px] break-words whitespace-pre-wrap text-danger">
          {problem ?? debug.error}
        </p>
      )}
      {stopped && <StoppedLine sessions={debug.sessions} exception={debug.exception} />}

      <SideSection title="Variables" open={variablesOpen} onToggle={toggleVariables} grow>
        <Scopes stopped={stopped} active={active} scopes={debug.scopes} />
      </SideSection>

      <SideSection
        title="Watch"
        detail={debug.watches.length ? String(debug.watches.length) : null}
        open={watchOpen}
        onToggle={toggleWatch}
        grow
      >
        <Watches projectId={project.id} />
      </SideSection>

      <SideSection title="Call stack" open={stackOpen} onToggle={toggleStack} grow>
        {mine && Object.keys(debug.sessions).length > 0 ? (
          <CallStack onOpenFile={onOpenFile} />
        ) : (
          <Quiet>Not debugging.</Quiet>
        )}
      </SideSection>

      <SideSection
        title="Breakpoints"
        detail={breakpoints.length ? String(breakpoints.length) : null}
        open={breakpointsOpen}
        onToggle={toggleBreakpoints}
        grow
      >
        <ExceptionFilters projectId={project.id} groups={exceptions} />
        <BreakpointList projectId={project.id} breakpoints={breakpoints} onOpenFile={onOpenFile} />
      </SideSection>
    </div>
  );
}

function Scopes({ stopped, active, scopes }: { stopped: boolean; active: boolean; scopes: Scope[] }) {
  if (!stopped) return <Quiet>{active ? 'Running…' : 'Not debugging.'}</Quiet>;
  if (scopes.length === 0) return <Quiet>No variables here.</Quiet>;
  return scopes.map((scope, i) => (
    <VariableNode
      key={scope.variablesReference}
      name={scope.name}
      value=""
      reference={scope.variablesReference}
      depth={0}
      scope
      initiallyOpen={!scope.expensive && i === 0}
    />
  ));
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="px-3.5 py-1 text-xs text-faint">{children}</p>;
}

function Toolbar({ stopped, starting, attached }: { stopped: boolean; starting: boolean; attached: boolean }) {
  return (
    <div role="toolbar" aria-label="Debug" className="flex min-w-0 flex-1 items-center gap-0.5">
      {stopped ? (
        <IconButton label={label('Continue', 'debug.continue')} size="sm" onClick={() => void step('continue')}>
          <PlayIcon className="size-3.5 text-success" />
        </IconButton>
      ) : (
        <IconButton
          label={label('Pause', 'debug.pause')}
          size="sm"
          disabled={starting}
          onClick={() => void step('pause')}
        >
          {starting ? <CircleNotchIcon className="size-3.5 animate-spin" /> : <PauseIcon className="size-3.5" />}
        </IconButton>
      )}
      <IconButton
        label={label('Step over', 'debug.stepOver')}
        size="sm"
        disabled={!stopped}
        onClick={() => void step('next')}
      >
        <ArrowArcRightIcon className="size-3.5" />
      </IconButton>
      <IconButton
        label={label('Step into', 'debug.stepInto')}
        size="sm"
        disabled={!stopped}
        onClick={() => void step('stepIn')}
      >
        <ArrowLineDownIcon className="size-3.5" />
      </IconButton>
      <IconButton
        label={label('Step out', 'debug.stepOut')}
        size="sm"
        disabled={!stopped}
        onClick={() => void step('stepOut')}
      >
        <ArrowLineUpIcon className="size-3.5" />
      </IconButton>
      <IconButton label={label('Restart', 'debug.restart')} size="sm" onClick={() => void restartDebugging()}>
        <ArrowCounterClockwiseIcon className="size-3.5" />
      </IconButton>
      <IconButton
        label={label(attached ? 'Detach, leaving the program running' : 'Stop', 'debug.stop')}
        size="sm"
        onClick={() => void stopDebugging()}
      >
        {attached ? <PlugsIcon className="size-3.5 text-danger" /> : <SquareIcon className="size-3.5 text-danger" />}
      </IconButton>
    </div>
  );
}

const REASONS: Record<string, string> = {
  breakpoint: 'Paused on a breakpoint',
  step: 'Paused after a step',
  exception: 'Paused on an exception',
  pause: 'Paused',
  entry: 'Paused on entry',
  'function breakpoint': 'Paused on a function breakpoint',
  'data breakpoint': 'Paused on a data breakpoint',
};

function StoppedLine({
  sessions,
  exception,
}: {
  sessions: Record<string, DebugSession>;
  exception: StoppedException | null;
}) {
  const stopped = Object.values(sessions).find((s) => s.stopped)?.stopped;
  if (!stopped) return null;
  if (exception) {
    return (
      <div
        role="status"
        className="mx-2 mb-2 rounded-control bg-danger/10 px-2.5 py-1.5 text-xs shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-danger)_30%,transparent)]"
      >
        <p className="flex items-center gap-1.5 font-medium text-danger">
          <WarningOctagonIcon className="size-3.5 shrink-0" />
          <span className="truncate">{exception.type}</span>
        </p>
        {exception.message && (
          <p className="mt-0.5 line-clamp-6 break-words whitespace-pre-wrap text-foreground">{exception.message}</p>
        )}
      </div>
    );
  }
  return (
    <p className="flex items-center gap-1.5 px-3.5 pb-1.5 text-[11px] text-warning">
      <span className="size-1.5 shrink-0 rounded-full bg-warning" />
      <span className="truncate">{stopped.description ?? REASONS[stopped.reason] ?? `Paused (${stopped.reason})`}</span>
    </p>
  );
}

// ---- Variables ----------------------------------------------------------------------------------------------------

/** A variable (or a scope) and, unfolded, what it holds; fetched when first unfolded. */
export function VariableNode({
  name,
  value,
  type,
  reference,
  depth,
  parentRef = 0,
  scope = false,
  initiallyOpen = false,
  error = false,
  onRemove,
}: {
  name: string;
  value: string;
  type?: string;
  reference: number;
  depth: number;
  /** The variable's container, to set its value. */
  parentRef?: number;
  scope?: boolean;
  initiallyOpen?: boolean;
  error?: boolean;
  onRemove?: () => void;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [editing, setEditing] = useState(false);
  const children = useDebugPart((s) => (reference > 0 ? s.children[reference] : undefined));
  useEffect(() => {
    if (open && reference > 0) void loadChildren(reference);
  }, [open, reference]);
  const expandable = reference > 0;
  const editable = !scope && parentRef > 0 && canSetVariables();
  return (
    <>
      <div
        role="treeitem"
        aria-expanded={expandable ? open : undefined}
        tabIndex={-1}
        onClick={() => expandable && setOpen((o) => !o)}
        onDoubleClick={() => editable && setEditing(true)}
        style={{ paddingLeft: depth * 12 + 8 }}
        className="group flex h-[22px] cursor-default items-center gap-1 rounded-[6px] pr-1 font-mono text-[12px] hover:bg-hover"
        title={type ? `${name}: ${type}` : undefined}
      >
        {expandable ? (
          <CaretRightIcon
            className={`size-3.5 shrink-0 text-faint transition-transform duration-100 ${open ? 'rotate-90' : ''}`}
          />
        ) : (
          <span className="size-3.5 shrink-0" />
        )}
        <span className={`shrink-0 ${scope ? 'font-sans text-xs font-medium text-muted' : 'text-accent-text'}`}>
          {name}
        </span>
        {!scope && <span className="shrink-0 text-faint">:</span>}
        {editing ? (
          <input
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the field opened by a double-click
            autoFocus
            aria-label={`New value of ${name}`}
            defaultValue={value}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(false);
              if (e.key === 'Enter') {
                void setVariable(parentRef, name, e.currentTarget.value);
                setEditing(false);
              }
            }}
            onBlur={() => setEditing(false)}
            className="h-5 min-w-0 flex-1 rounded-[4px] border border-accent bg-panel px-1 outline-none"
          />
        ) : (
          <span className={`min-w-0 flex-1 truncate ${error ? 'text-danger' : 'text-foreground'}`}>{value}</span>
        )}
        {onRemove && (
          <span className="hidden shrink-0 group-hover:flex">
            <IconButton
              label="Remove the expression"
              size="sm"
              className="size-5!"
              onClick={(e) => {
                e.stopPropagation();
                onRemove();
              }}
            >
              <XIcon className="size-3" />
            </IconButton>
          </span>
        )}
      </div>
      {open &&
        expandable &&
        (children === undefined ? (
          <p style={{ paddingLeft: depth * 12 + 30 }} className="h-[22px] text-[11px] leading-[22px] text-faint">
            Loading…
          </p>
        ) : (
          children.map((child: Variable) => (
            <VariableNode
              key={`${child.name}:${child.variablesReference}`}
              name={child.name}
              value={child.value}
              type={child.type}
              reference={child.variablesReference}
              depth={depth + 1}
              parentRef={reference}
            />
          ))
        ))}
    </>
  );
}

function Watches({ projectId }: { projectId: string }) {
  const debug = useDebug();
  const [adding, setAdding] = useState(false);
  const stopped = debug.status === 'stopped' && debug.projectId === projectId;
  return (
    <div role="tree" aria-label="Watch expressions">
      {debug.watches.map((expression) => {
        const value = stopped ? debug.watchValues[expression] : undefined;
        return (
          <VariableNode
            key={`${expression}:${value?.ref ?? 0}`}
            name={expression}
            value={value ? value.value : 'not available'}
            error={value?.error}
            reference={value?.ref ?? 0}
            depth={0}
            onRemove={() => removeWatch(projectId, expression)}
          />
        );
      })}
      {adding ? (
        <input
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by "Add expression"
          autoFocus
          aria-label="Expression to watch"
          placeholder="Expression to watch"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setAdding(false);
            if (e.key === 'Enter') {
              addWatch(projectId, e.currentTarget.value);
              setAdding(false);
            }
          }}
          onBlur={() => setAdding(false)}
          className="mx-2 mt-0.5 h-6 w-[calc(100%-16px)] rounded-control border border-accent bg-panel px-1.5 font-mono text-[12px] outline-none"
        />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="flex h-[22px] items-center gap-1 px-2.5 text-xs text-faint hover:text-foreground"
        >
          <PlusIcon className="size-3.5" />
          Add expression
        </button>
      )}
    </div>
  );
}

// ---- Call stack ---------------------------------------------------------------------------------------------------

function CallStack({ onOpenFile }: { onOpenFile: (path: string, line?: number) => void }) {
  const debug = useDebug();
  const sessions = Object.values(debug.sessions);
  // js-debug's parent session hosts the program's: the children are what is shown.
  const shown = sessions.filter((s) => !sessions.some((o) => o.parent === s.id));
  return (
    <div role="tree" aria-label="Call stack">
      {shown.map((session) => (
        <SessionStack
          key={session.id}
          session={session}
          titled={shown.length > 1}
          focus={debug.focus}
          onOpenFile={onOpenFile}
        />
      ))}
    </div>
  );
}

function SessionStack({
  session,
  titled,
  focus,
  onOpenFile,
}: {
  session: DebugSession;
  titled: boolean;
  focus: { session: string; threadId: number; frameId: number | null } | null;
  onOpenFile: (path: string, line?: number) => void;
}) {
  let threads = session.threads;
  if (threads.length === 0 && session.stopped?.threadId != null) {
    threads = [{ id: session.stopped.threadId, name: 'Thread' }];
  }
  return (
    <>
      {titled && (
        <p className="h-[22px] truncate px-2.5 text-xs leading-[22px] font-medium text-muted">{session.name}</p>
      )}
      {threads.length === 0 && (
        <p className="h-[22px] px-3 text-[11px] leading-[22px] text-faint">{session.stopped ? 'Paused' : 'Running'}</p>
      )}
      {threads.map((thread) => (
        <ThreadStack
          key={thread.id}
          session={session}
          thread={thread}
          multiple={threads.length > 1}
          focus={focus}
          onOpenFile={onOpenFile}
        />
      ))}
    </>
  );
}

function ThreadStack({
  session,
  thread,
  multiple,
  focus,
  onOpenFile,
}: {
  session: DebugSession;
  thread: { id: number; name: string };
  multiple: boolean;
  focus: { session: string; threadId: number; frameId: number | null } | null;
  onOpenFile: (path: string, line?: number) => void;
}) {
  const frames = session.frames[thread.id];
  const paused = Boolean(session.stopped && (session.stopped.allThreads || session.stopped.threadId === thread.id));
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (paused && !frames) void loadFrames(session.id, thread.id);
  }, [paused, frames, session.id, thread.id]);
  const showFrames = !multiple || open;
  return (
    <>
      {multiple && (
        <div
          role="treeitem"
          aria-expanded={open}
          tabIndex={-1}
          onClick={() => setOpen((o) => !o)}
          className="flex h-[22px] items-center gap-1 rounded-[6px] px-2 text-xs hover:bg-hover"
        >
          <CaretRightIcon className={`size-3.5 text-faint transition-transform ${open ? 'rotate-90' : ''}`} />
          <span className="min-w-0 flex-1 truncate">{thread.name}</span>
          <span className="shrink-0 text-[11px] text-faint">{paused ? 'Paused' : 'Running'}</span>
        </div>
      )}
      {showFrames &&
        paused &&
        (frames ?? []).map((frame: StackFrame) => (
          <FrameRow
            key={frame.id}
            sessionId={session.id}
            threadId={thread.id}
            frame={frame}
            indent={multiple}
            selected={focus?.session === session.id && focus.frameId === frame.id}
            onOpenFile={onOpenFile}
          />
        ))}
    </>
  );
}

function FrameRow({
  sessionId,
  threadId,
  frame,
  indent,
  selected,
  onOpenFile,
}: {
  sessionId: string;
  threadId: number;
  frame: StackFrame;
  indent: boolean;
  selected: boolean;
  onOpenFile: (path: string, line?: number) => void;
}) {
  const path = framePath(sessionId, frame);
  const outside = !path || frame.presentationHint === 'subtle' || frame.source?.presentationHint === 'deemphasize';
  if (frame.presentationHint === 'label') {
    return (
      <p className={`h-[22px] truncate text-[11px] leading-[22px] text-faint ${indent ? 'pl-8' : 'pl-3'}`}>
        {frame.name}
      </p>
    );
  }
  const where = frame.source?.name ?? (frame.source?.path ? baseName(frame.source.path) : null);
  return (
    <div
      role="treeitem"
      aria-selected={selected}
      tabIndex={-1}
      onClick={() => {
        void selectFrame(sessionId, threadId, frame);
        if (path) onOpenFile(path, frame.line);
      }}
      title={frame.source?.path ?? frame.name}
      className={`flex h-[22px] cursor-default items-center gap-1.5 rounded-[6px] pr-2 text-xs ${indent ? 'pl-7' : 'pl-2.5'} ${
        selected ? 'bg-accent-soft' : 'hover:bg-hover'
      } ${outside ? 'text-faint' : ''}`}
    >
      <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{frame.name}</span>
      {where && (
        <span className="num shrink-0 truncate text-[11px] text-faint">
          {where}:{frame.line}
        </span>
      )}
    </div>
  );
}

// ---- Breakpoints --------------------------------------------------------------------------------------------------

/** The exceptions to stop on, a checkbox per filter of each adapter; the adapters named when there are several. */
function ExceptionFilters({ projectId, groups }: { projectId: string; groups: ExceptionGroup[] }) {
  return groups.map((group) => (
    <div key={group.adapter} role="group" aria-label={`Exceptions (${group.name})`}>
      {groups.length > 1 && (
        <p className="h-[22px] truncate px-2.5 text-[11px] leading-[22px] text-faint">{group.name}</p>
      )}
      {group.filters.map((filter) => (
        <label
          key={filter.filter}
          title={filter.description}
          className="flex h-[22px] items-center gap-1.5 rounded-[6px] pr-1 pl-2.5 text-xs hover:bg-hover"
        >
          <input
            type="checkbox"
            checked={filter.enabled}
            onChange={(e) =>
              void setExceptionFilters(
                projectId,
                group.adapter,
                group.filters.filter((f) => (f === filter ? e.target.checked : f.enabled)).map((f) => f.filter),
              )
            }
            className="size-3 shrink-0 accent-[var(--color-accent)]"
          />
          <span className="truncate">{filter.label}</span>
        </label>
      ))}
    </div>
  ));
}

function BreakpointList({
  projectId,
  breakpoints,
  onOpenFile,
}: {
  projectId: string;
  breakpoints: Breakpoint[];
  onOpenFile: (path: string, line?: number) => void;
}) {
  const debug = useDebug();
  const live = debug.projectId === projectId && Object.keys(debug.sessions).length > 0;
  const sorted = useMemo(
    () => [...breakpoints].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line),
    [breakpoints],
  );
  if (sorted.length === 0) {
    return <Quiet>Click left of a line number to stop there; right-click for a condition or a log message.</Quiet>;
  }
  const allOff = sorted.every((b) => !b.enabled);
  return (
    <div role="list" aria-label="Breakpoints">
      <div className="flex justify-end gap-0.5 px-1.5">
        <IconButton
          label={allOff ? 'Turn every breakpoint on' : 'Turn every breakpoint off'}
          size="sm"
          onClick={() => void changeAllBreakpoints(projectId, allOff ? 'enable' : 'disable')}
        >
          <ProhibitIcon className="size-3.5" />
        </IconButton>
        <IconButton
          label="Remove every breakpoint"
          size="sm"
          onClick={() => void changeAllBreakpoints(projectId, 'remove')}
        >
          <ListDashesIcon className="size-3.5" />
        </IconButton>
      </div>
      {sorted.map((b) => {
        const verified = live ? verifiedOf(b.path, b.line) : null;
        let detail: string | null = null;
        if (b.logMessage) detail = `log ${b.logMessage}`;
        else if (b.condition) detail = `if ${b.condition}`;
        else if (b.hitCondition) detail = `hit ${b.hitCondition}`;
        return (
          <div
            key={`${b.path}:${b.line}`}
            role="listitem"
            className="group flex h-[22px] items-center gap-1.5 rounded-[6px] pr-1 pl-2.5 text-xs hover:bg-hover"
            title={verified && !verified.verified ? (verified.message ?? 'Not bound to code yet') : b.path}
          >
            <input
              type="checkbox"
              aria-label={`Breakpoint at ${baseName(b.path)} line ${b.line}`}
              checked={b.enabled}
              onChange={(e) => putBreakpoint(projectId, { ...b, enabled: e.target.checked })}
              className="size-3 shrink-0 accent-[var(--color-accent)]"
            />
            <button
              type="button"
              onClick={() => onOpenFile(b.path, b.line)}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            >
              <FileIcon name={baseName(b.path)} className="size-3.5 shrink-0" />
              <span className={`shrink-0 ${b.enabled ? '' : 'text-faint'}`}>{baseName(b.path)}</span>
              {detail && <span className="min-w-0 truncate font-mono text-[11px] text-faint">{detail}</span>}
              {verified && !verified.verified && b.enabled && (
                <span className="shrink-0 text-[11px] text-warning">unbound</span>
              )}
            </button>
            <span className="num shrink-0 text-[11px] text-faint group-hover:hidden">{b.line}</span>
            <span className="hidden shrink-0 group-hover:flex">
              <IconButton
                label="Remove the breakpoint"
                size="sm"
                className="size-5!"
                onClick={() => removeBreakpoint(projectId, b.path, b.line)}
              >
                <XIcon className="size-3" />
              </IconButton>
            </span>
          </div>
        );
      })}
    </div>
  );
}
