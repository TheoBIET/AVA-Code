import { useSyncExternalStore } from 'react';

import { type Breakpoint, type DapMessage, type DebugConfig, api, errorMessage } from './api';
import { setGlobalContext } from './commands';

/**
 * The debugger's state: one debug run at a time (its sessions: js-debug starts a child per program), where it stopped,
 * the frame looked at, its variables, the watch expressions and the Debug console; and the breakpoints, per project.
 * The Run and Debug view, the editor (gutter, current line, hover) and the commands (F5, F10…) share it. The
 * adapters run in Rust (`dap.rs`); this side asks them through `dap_request`.
 */
export type DebugThread = { id: number; name: string };

export type DebugSource = { name?: string; path?: string; sourceReference?: number; presentationHint?: string };

export type StackFrame = {
  id: number;
  name: string;
  line: number;
  column: number;
  source?: DebugSource;
  presentationHint?: 'normal' | 'label' | 'subtle';
};

export type Scope = { name: string; variablesReference: number; expensive?: boolean };

export type Variable = {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
  evaluateName?: string;
};

export type DebugSession = {
  id: string;
  parent: string | null;
  name: string;
  root: string;
  capabilities: Record<string, unknown>;
  threads: DebugThread[];
  /** Where and why it stopped; null while it runs. */
  stopped: { threadId: number | null; reason: string; description: string | null; allThreads: boolean } | null;
  /** By thread, once asked. */
  frames: Record<number, StackFrame[]>;
};

export type ConsoleLine = {
  id: number;
  category: 'stdout' | 'stderr' | 'console' | 'important' | 'input' | 'result' | 'error';
  text: string;
  /** An object to unfold (an evaluation's result, a logged object). */
  ref: number;
};

export type DebugLocation = { path: string; line: number; column: number; at: number };

export type WatchValue = { value: string; ref: number; error: boolean };

export type DebugStatus = 'idle' | 'starting' | 'running' | 'stopped';

export type DebugState = {
  projectId: string | null;
  config: DebugConfig | null;
  file: string | null;
  status: DebugStatus;
  error: string | null;
  sessions: Record<string, DebugSession>;
  rootId: string | null;
  focus: { session: string; threadId: number; frameId: number | null } | null;
  /** The focused frame's place in the project, for the editor; null outside it. */
  location: DebugLocation | null;
  scopes: Scope[];
  /** Children by `variablesReference`, for this stop. */
  children: Record<number, Variable[]>;
  console: ConsoleLine[];
  consoleOpen: boolean;
  watches: string[];
  watchValues: Record<string, WatchValue>;
  breakpoints: Record<string, Breakpoint[]>;
  /** Whether the adapter took a breakpoint, by `path:line`. */
  verified: Record<string, { verified: boolean; message: string | null }>;
};

const EMPTY: DebugState = {
  projectId: null,
  config: null,
  file: null,
  status: 'idle',
  error: null,
  sessions: {},
  rootId: null,
  focus: null,
  location: null,
  scopes: [],
  children: {},
  console: [],
  consoleOpen: false,
  watches: [],
  watchValues: {},
  breakpoints: {},
  verified: {},
};

let state: DebugState = EMPTY;
const listeners = new Set<() => void>();
/** Breakpoint ids an adapter gave, to their `path:line`. */
const breakpointIds = new Map<string, string>();
let lineId = 0;

function set(change: Partial<DebugState> | ((s: DebugState) => Partial<DebugState>)) {
  const next = typeof change === 'function' ? change(state) : change;
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

// F5 starts or goes on, F10 steps only while paused: the keys' `when` clauses read these.
setGlobalContext(() => ({
  inDebugMode: state.status !== 'idle',
  debugState: { idle: 'inactive', starting: 'initializing', running: 'running', stopped: 'stopped' }[state.status],
}));

export function subscribeDebug(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function debugState(): DebugState {
  return state;
}

export function useDebug(): DebugState {
  return useSyncExternalStore(subscribeDebug, debugState);
}

/** A part of the state only: the component re-renders when it changes. */
export function useDebugPart<T>(pick: (s: DebugState) => T): T {
  return useSyncExternalStore(subscribeDebug, () => pick(state));
}

const key = (path: string, line: number) => `${path}:${line}`;

// ---- Breakpoints --------------------------------------------------------------------------------------------------

const loaded = new Set<string>();

export async function loadBreakpoints(projectId: string): Promise<void> {
  if (loaded.has(projectId)) return;
  loaded.add(projectId);
  try {
    const list = await api.debugBreakpoints(projectId);
    set((s) => ({ breakpoints: { ...s.breakpoints, [projectId]: list } }));
  } catch {
    loaded.delete(projectId);
  }
}

export function breakpointsOf(projectId: string): Breakpoint[] {
  return state.breakpoints[projectId] ?? [];
}

/** Replaces a file's breakpoints, saved and sent to the sessions running. */
export async function setFileBreakpoints(projectId: string, path: string, list: Breakpoint[]): Promise<void> {
  const others = breakpointsOf(projectId).filter((b) => b.path !== path);
  const mine = list.map((b) => ({ ...b, path })).sort((a, b) => a.line - b.line);
  set((s) => ({ breakpoints: { ...s.breakpoints, [projectId]: [...others, ...mine] } }));
  try {
    const all = await api.debugSetBreakpoints(projectId, path, mine);
    set((s) => ({ breakpoints: { ...s.breakpoints, [projectId]: all } }));
  } catch (e) {
    say(`Could not save the breakpoints: ${errorMessage(e)}\n`, 'error');
  }
}

export function toggleBreakpoint(projectId: string, path: string, line: number) {
  const mine = breakpointsOf(projectId).filter((b) => b.path === path);
  const there = mine.some((b) => b.line === line);
  void setFileBreakpoints(
    projectId,
    path,
    there ? mine.filter((b) => b.line !== line) : [...mine, { path, line, enabled: true }],
  );
}

/** Adds or changes the breakpoint on its line. */
export function putBreakpoint(projectId: string, breakpoint: Breakpoint) {
  const mine = breakpointsOf(projectId).filter((b) => b.path === breakpoint.path && b.line !== breakpoint.line);
  void setFileBreakpoints(projectId, breakpoint.path, [...mine, breakpoint]);
}

export function removeBreakpoint(projectId: string, path: string, line: number) {
  const mine = breakpointsOf(projectId).filter((b) => b.path === path && b.line !== line);
  void setFileBreakpoints(projectId, path, mine);
}

/** Every breakpoint on or off, or all removed. */
export async function changeAllBreakpoints(projectId: string, change: 'enable' | 'disable' | 'remove') {
  const all = breakpointsOf(projectId);
  const files = [...new Set(all.map((b) => b.path))];
  for (const path of files) {
    const mine = all.filter((b) => b.path === path);
    await setFileBreakpoints(
      projectId,
      path,
      change === 'remove' ? [] : mine.map((b) => ({ ...b, enabled: change === 'enable' })),
    );
  }
}

export function verifiedOf(path: string, line: number) {
  return state.verified[key(path, line)] ?? null;
}

// ---- The Debug console --------------------------------------------------------------------------------------------

function say(text: string, category: ConsoleLine['category'], ref = 0) {
  lineId += 1;
  const line: ConsoleLine = { id: lineId, category, text, ref };
  // The last 2,000 lines: a chatty program does not fill the memory.
  set((s) => ({ console: [...s.console.slice(-1999), line] }));
}

export function clearConsole() {
  set({ console: [] });
}

export function showConsole(open: boolean) {
  set({ consoleOpen: open });
}

// ---- Running ------------------------------------------------------------------------------------------------------

/** The folder of the project's sessions, to read frames' paths from. */
function relativePath(session: DebugSession | undefined, path: string | undefined): string | null {
  if (!session || !path) return null;
  const root = session.root.endsWith('/') ? session.root : `${session.root}/`;
  return path.startsWith(root) ? path.slice(root.length) : null;
}

/** A frame's file in the project, or null when it is outside (node's internals, a library). */
export function framePath(sessionId: string, frame: StackFrame): string | null {
  return relativePath(state.sessions[sessionId], frame.source?.path);
}

function updateSession(id: string, change: (s: DebugSession) => Partial<DebugSession>) {
  set((s) => {
    const session = s.sessions[id];
    if (!session) return {};
    return { sessions: { ...s.sessions, [id]: { ...session, ...change(session) } } };
  });
}

const OUTPUT_CATEGORIES = ['stdout', 'stderr', 'important'] as const;

function statusAfter(left: number, sessions: Record<string, DebugSession>, now: DebugStatus): DebugStatus {
  if (left === 0) return 'idle';
  return anyStopped(sessions) ? 'stopped' : now;
}

function anyStopped(sessions: Record<string, DebugSession>) {
  return Object.values(sessions).some((s) => s.stopped);
}

function onMessage(message: DapMessage) {
  if (message.kind === 'session') {
    const session: DebugSession = {
      id: message.session,
      parent: message.parent,
      name: message.name,
      root: message.root,
      capabilities: {},
      threads: [],
      stopped: null,
      frames: {},
    };
    set((s) => ({
      sessions: { ...s.sessions, [message.session]: session },
      rootId: message.parent ? s.rootId : message.session,
    }));
    return;
  }
  if (message.kind === 'capabilities') {
    updateSession(message.session, () => ({ capabilities: message.capabilities }));
    return;
  }
  if (message.kind === 'breakpoints') {
    set((s) => {
      const verified = { ...s.verified };
      for (const b of message.breakpoints) {
        verified[key(message.path, b.line)] = { verified: b.verified, message: b.message };
        if (b.id !== null) breakpointIds.set(`${message.session}:${b.id}`, key(message.path, b.line));
      }
      return { verified };
    });
    return;
  }
  if (message.kind === 'ended') {
    set((s) => {
      const sessions = { ...s.sessions };
      delete sessions[message.session];
      const left = Object.keys(sessions).length;
      const focusGone = s.focus?.session === message.session;
      return {
        sessions,
        rootId: s.rootId === message.session ? null : s.rootId,
        status: statusAfter(left, sessions, s.status),
        focus: focusGone ? null : s.focus,
        location: focusGone || left === 0 ? null : s.location,
        scopes: focusGone ? [] : s.scopes,
        verified: left === 0 ? {} : s.verified,
      };
    });
    if (Object.keys(state.sessions).length === 0) say('Debugging ended.\n', 'console');
    return;
  }
  const body = message.body ?? {};
  switch (message.event) {
    case 'output': {
      const category = String(body.category ?? 'console');
      if (category === 'telemetry') return;
      const text = String(body.output ?? '');
      const ref = Number(body.variablesReference ?? 0);
      const tone = OUTPUT_CATEGORIES.find((c) => c === category) ?? 'console';
      say(text, tone, ref);
      return;
    }
    case 'stopped':
      void onStopped(message.session, body);
      return;
    case 'continued': {
      const all = body.allThreadsContinued !== false;
      markRunning(message.session, all ? null : Number(body.threadId));
      return;
    }
    case 'thread':
      void loadThreads(message.session);
      return;
    case 'breakpoint': {
      const b: Record<string, unknown> =
        body.breakpoint && typeof body.breakpoint === 'object' ? { ...body.breakpoint } : {};
      const at = typeof b.id === 'number' ? breakpointIds.get(`${message.session}:${b.id}`) : undefined;
      if (at) {
        const text = typeof b.message === 'string' ? b.message : null;
        set((s) => ({ verified: { ...s.verified, [at]: { verified: Boolean(b.verified), message: text } } }));
      }
      return;
    }
    case 'exited':
      say(`The program exited with code ${String(body.exitCode ?? '?')}.\n`, 'console');
      return;
    default:
  }
}

function markRunning(sessionId: string, threadId: number | null) {
  set((s) => {
    const session = s.sessions[sessionId];
    if (!session) return {};
    const stillStopped = threadId !== null && session.stopped && session.stopped.threadId !== threadId;
    const sessions = {
      ...s.sessions,
      [sessionId]: { ...session, stopped: stillStopped ? session.stopped : null, frames: {} },
    };
    const focusHere = s.focus?.session === sessionId;
    return {
      sessions,
      status: anyStopped(sessions) ? 'stopped' : 'running',
      focus: focusHere ? null : s.focus,
      location: focusHere ? null : s.location,
      scopes: focusHere ? [] : s.scopes,
      children: focusHere ? {} : s.children,
    };
  });
}

async function request<T>(session: string, command: string, args: Record<string, unknown> = {}): Promise<T> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the response's body, as DAP defines it
  return (await api.dapRequest(session, command, args)) as T;
}

async function loadThreads(sessionId: string): Promise<DebugThread[]> {
  try {
    const { threads } = await request<{ threads: DebugThread[] }>(sessionId, 'threads');
    updateSession(sessionId, () => ({ threads }));
    return threads;
  } catch {
    return state.sessions[sessionId]?.threads ?? [];
  }
}

export async function loadFrames(sessionId: string, threadId: number): Promise<StackFrame[]> {
  try {
    const { stackFrames } = await request<{ stackFrames: StackFrame[] }>(sessionId, 'stackTrace', {
      threadId,
      startFrame: 0,
      levels: 200,
    });
    updateSession(sessionId, (s) => ({ frames: { ...s.frames, [threadId]: stackFrames } }));
    return stackFrames;
  } catch (e) {
    say(`${errorMessage(e)}\n`, 'error');
    return [];
  }
}

async function onStopped(sessionId: string, body: Record<string, unknown>) {
  const threadId = typeof body.threadId === 'number' ? body.threadId : null;
  const stopped = {
    threadId,
    reason: String(body.reason ?? 'pause'),
    description: typeof body.description === 'string' ? body.description : null,
    allThreads: Boolean(body.allThreadsStopped),
  };
  updateSession(sessionId, () => ({ stopped, frames: {} }));
  set({ status: 'stopped' });
  const threads = await loadThreads(sessionId);
  const thread = threadId ?? threads[0]?.id;
  if (thread === undefined) return;
  const frames = await loadFrames(sessionId, thread);
  // The top frame, as VS Code: or the first one in the project when the top one is not (a library's).
  const top = frames.find((f) => framePath(sessionId, f) && f.presentationHint !== 'subtle') ?? frames[0] ?? null;
  await selectFrame(sessionId, thread, top);
  if (body.reason === 'exception' && body.text) say(`${String(body.text)}\n`, 'stderr');
}

/** Looks at a frame: its place in the editor, its scopes, the watch expressions in it. */
export async function selectFrame(sessionId: string, threadId: number, frame: StackFrame | null) {
  const path = frame ? framePath(sessionId, frame) : null;
  set({
    focus: { session: sessionId, threadId, frameId: frame?.id ?? null },
    location: path && frame ? { path, line: frame.line, column: frame.column, at: Date.now() } : null,
    scopes: [],
    children: {},
  });
  if (!frame) return;
  try {
    const { scopes } = await request<{ scopes: Scope[] }>(sessionId, 'scopes', { frameId: frame.id });
    if (state.focus?.frameId !== frame.id) return;
    set({ scopes });
    // The first scope unfolded at once, as VS Code: its variables are what one looks at.
    const first = scopes.find((s) => !s.expensive);
    if (first) await loadChildren(first.variablesReference);
  } catch (e) {
    say(`${errorMessage(e)}\n`, 'error');
  }
  void refreshWatches();
}

export async function loadChildren(ref: number): Promise<Variable[]> {
  const session = state.focus?.session;
  if (!session || ref <= 0) return [];
  const known = state.children[ref];
  if (known) return known;
  try {
    const { variables } = await request<{ variables: Variable[] }>(session, 'variables', { variablesReference: ref });
    set((s) => ({ children: { ...s.children, [ref]: variables } }));
    return variables;
  } catch {
    return [];
  }
}

export async function setVariable(parentRef: number, name: string, value: string): Promise<void> {
  const session = state.focus?.session;
  if (!session) return;
  try {
    const result = await request<{ value: string; type?: string; variablesReference?: number }>(
      session,
      'setVariable',
      {
        variablesReference: parentRef,
        name,
        value,
      },
    );
    set((s) => ({
      children: {
        ...s.children,
        [parentRef]: (s.children[parentRef] ?? []).map((v) =>
          v.name === name ? { ...v, value: result.value, variablesReference: result.variablesReference ?? 0 } : v,
        ),
      },
    }));
    void refreshWatches();
  } catch (e) {
    say(`Could not set ${name}: ${errorMessage(e)}\n`, 'error');
  }
}

export function canSetVariables(): boolean {
  const session = state.focus ? state.sessions[state.focus.session] : undefined;
  return Boolean(session?.capabilities.supportsSetVariable);
}

/** Evaluates in the frame looked at. */
export async function evaluate(expression: string, context: 'repl' | 'watch' | 'hover'): Promise<WatchValue> {
  const focus = state.focus;
  const session = focus?.session ?? state.rootId;
  if (!session) throw new Error('Nothing is being debugged.');
  const result = await request<{ result: string; variablesReference?: number }>(session, 'evaluate', {
    expression,
    frameId: focus?.frameId ?? undefined,
    context,
  });
  return { value: result.result, ref: result.variablesReference ?? 0, error: false };
}

export async function evaluateInConsole(expression: string) {
  const text = expression.trim();
  if (!text) return;
  say(`${text}\n`, 'input');
  try {
    const result = await evaluate(text, 'repl');
    say(`${result.value}\n`, 'result', result.ref);
  } catch (e) {
    say(`${errorMessage(e)}\n`, 'error');
  }
}

// ---- Watch expressions --------------------------------------------------------------------------------------------

const watchKey = (projectId: string) => `ava.debug.watch.${projectId}`;

export function loadWatches(projectId: string) {
  if (state.projectId === projectId && state.watches.length) return;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(watchKey(projectId)) ?? '[]');
    if (Array.isArray(saved)) set({ watches: saved.filter((w): w is string => typeof w === 'string') });
  } catch {
    // A broken value: no watches.
  }
}

function saveWatches(projectId: string | null, watches: string[]) {
  if (projectId) localStorage.setItem(watchKey(projectId), JSON.stringify(watches));
}

export function addWatch(projectId: string, expression: string) {
  const text = expression.trim();
  if (!text || state.watches.includes(text)) return;
  const watches = [...state.watches, text];
  set({ watches });
  saveWatches(projectId, watches);
  void refreshWatches();
}

export function removeWatch(projectId: string, expression: string) {
  const watches = state.watches.filter((w) => w !== expression);
  set({ watches });
  saveWatches(projectId, watches);
}

export async function refreshWatches() {
  if (state.status !== 'stopped') return;
  const values: Record<string, WatchValue> = {};
  for (const expression of state.watches) {
    try {
      values[expression] = await evaluate(expression, 'watch');
    } catch (e) {
      values[expression] = { value: errorMessage(e), ref: 0, error: true };
    }
  }
  set({ watchValues: values });
}

// ---- Starting, stepping, stopping ---------------------------------------------------------------------------------

/** Starts debugging a configuration; `file` is the open file, for `${file}`. */
export async function startDebugging(projectId: string, config: DebugConfig, file: string | null) {
  if (state.status !== 'idle') return;
  breakpointIds.clear();
  loadWatches(projectId);
  set({
    projectId,
    config,
    file,
    status: 'starting',
    error: null,
    sessions: {},
    rootId: null,
    focus: null,
    location: null,
    scopes: [],
    children: {},
    console: [],
    consoleOpen: true,
    watchValues: {},
    verified: {},
  });
  try {
    await api.dapStart(projectId, config.config, file, onMessage);
    if (debugState().status === 'starting') set({ status: Object.keys(state.sessions).length ? 'running' : 'idle' });
  } catch (e) {
    const message = errorMessage(e);
    say(`${message}\n`, 'error');
    set({ status: 'idle', error: message, sessions: {}, rootId: null });
  }
}

export async function stopDebugging() {
  const root = state.rootId ?? Object.keys(state.sessions)[0];
  if (!root) {
    set({ status: 'idle' });
    return;
  }
  try {
    await api.dapStop(root);
  } catch (e) {
    say(`${errorMessage(e)}\n`, 'error');
  }
}

export async function restartDebugging() {
  const { projectId, config, file } = state;
  if (!projectId || !config) return;
  await stopDebugging();
  // The sessions' `ended` come through the channel: wait for them, a few seconds at most.
  const deadline = Date.now() + 5000;
  while (state.status !== 'idle' && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  set({ status: 'idle', sessions: {}, rootId: null });
  await startDebugging(projectId, config, file);
}

type Step = 'continue' | 'next' | 'stepIn' | 'stepOut' | 'pause';

/** Continue, step over, into, out of, or pause the thread looked at. */
export async function step(command: Step) {
  const focus = state.focus;
  const all = Object.values(state.sessions);
  // js-debug's parent session runs no program: its children (the leaves) do.
  const leaves = all.filter((s) => !all.some((o) => o.parent === s.id));
  const sessionId =
    focus?.session ?? (leaves.find((s) => s.stopped) ?? (command === 'pause' ? leaves[0] : undefined))?.id ?? null;
  if (!sessionId) return;
  const session = state.sessions[sessionId];
  let threadId: number | null | undefined = focus?.threadId ?? session?.stopped?.threadId ?? session?.threads[0]?.id;
  if (threadId == null) {
    if (command !== 'pause') return;
    threadId = (await loadThreads(sessionId))[0]?.id ?? 0;
  }
  try {
    if (command !== 'pause') markRunning(sessionId, null);
    await request(sessionId, command, { threadId });
  } catch (e) {
    say(`${errorMessage(e)}\n`, 'error');
  }
}
