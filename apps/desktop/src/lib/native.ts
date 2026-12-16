import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import type { ChatEvent, Project } from './api';

/** Terminals, browser tabs and Docker need the app; in a plain browser (`pnpm dev:web`) they say so. */
export const native = isTauri();

function needsApp(): never {
  throw new Error('Only in the AVA Code app.');
}

// Terminals.

export async function terminalOpen(
  projectId: string,
  command: string[] | null,
  agent: string | null,
  dir: string | null,
  cols: number,
  rows: number,
  onData: (bytes: Uint8Array) => void,
  /** A team member: it runs on its own runtime, as itself. */
  member: string | null = null,
  /** An agent's start: the watchdog's ticket (`lib/watchdog.ts`). */
  ticket: number | null = null,
  /** The agent's account id, in place of the project's or the active one (a handover after a usage limit). */
  account: string | null = null,
  /** The design server's terminal (`design-server-run`): the backend watches its output and its end. */
  designServer = false,
): Promise<number> {
  if (!native) needsApp();
  const output = new Channel<ArrayBuffer | number[]>();
  output.onmessage = (data) => onData(data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data));
  return invoke('terminal_open', {
    projectId,
    command,
    agent,
    member,
    dir,
    cols,
    rows,
    output,
    ticket,
    account,
    designServer,
  });
}

/**
 * Shows a terminal that is already open in this page from now on: what it wrote last arrives first, then what it
 * writes. A pop-out window takes a session's terminals this way, and the main window takes them back.
 */
export async function terminalAttach(id: number, onData: (bytes: Uint8Array) => void): Promise<void> {
  if (!native) needsApp();
  const output = new Channel<ArrayBuffer | number[]>();
  output.onmessage = (data) => onData(data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data));
  return invoke('terminal_attach', { id, output });
}

/** A dropped file's bytes, kept in a temporary folder: the shell-quoted path to type for it. */
export async function terminalStageDrop(file: File): Promise<string> {
  if (!native) needsApp();
  return invoke('terminal_stage_drop', await file.arrayBuffer(), { headers: { name: encodeURIComponent(file.name) } });
}

export const terminalWrite = (id: number, data: string) => invoke<void>('terminal_write', { id, data });
export const terminalResize = (id: number, cols: number, rows: number) =>
  invoke<void>('terminal_resize', { id, cols, rows });
export const terminalClose = (id: number) => invoke<void>('terminal_close', { id });

export function onTerminalExit(handler: (id: number, code: number | null) => void): Promise<UnlistenFn> {
  if (!native) return Promise.resolve(() => {});
  return listen<{ id: number; code: number | null }>('terminal-exit', (e) => handler(e.payload.id, e.payload.code));
}

// Chats with agents.

export type ChatStart = {
  projectId: string;
  chatId: string;
  agent: string;
  workspace: string | null;
  conversation: string | null;
  /** The conversation already has messages (or began in a terminal): resume it instead of starting it. */
  resume: boolean;
  /** Claude Code's permission mode or Codex's approval setting, as picked in the chat. */
  mode: string | null;
  /** The configured one, for a chat without a pick and a conversation that never noted one of its own. */
  defaultMode?: string | null;
  /** A note the chat starts with. */
  notice: string | null;
  /** The model and reasoning effort picked in the chat; null leaves the agent's own. */
  model: string | null;
  effort: string | null;
  /** The watchdog's ticket (`lib/watchdog.ts`). */
  ticket: number | null;
  /** An account id of the agent; the project's (or the active one) when null. */
  account?: string | null;
};

export async function chatOpen(start: ChatStart, onEvent: (event: ChatEvent) => void): Promise<number> {
  if (!native) needsApp();
  const events = new Channel<ChatEvent>();
  events.onmessage = onEvent;
  return invoke('chat_open', { ...start, events });
}
/** A chat already open gets its events here from now on (a pop-out window, or the main window taking it back). */
export async function chatAttach(id: number, onEvent: (event: ChatEvent) => void): Promise<void> {
  if (!native) needsApp();
  const events = new Channel<ChatEvent>();
  events.onmessage = onEvent;
  return invoke('chat_attach', { id, events });
}
export const chatSend = (id: number, text: string, attachments: string[] = []) =>
  invoke<void>('chat_send', { id, text, attachments });
export const chatAnswer = (id: number, request: string, allow: boolean, always: boolean) =>
  invoke<void>('chat_answer', { id, request, allow, always });
export const chatInterrupt = (id: number) => invoke<void>('chat_interrupt', { id });
export const chatClose = (id: number) => invoke<void>('chat_close', { id });
/**
 * A chat's transcript. With none yet, a chat continuing a Claude Code conversation (begun in a terminal) gets that
 * conversation's own log.
 */
export const chatHistory = (
  chatId: string,
  from: { projectId: string; agent: string; conversation: string | null } | null = null,
) =>
  native
    ? invoke<ChatEvent[]>('chat_history', {
        chatId,
        projectId: from?.projectId ?? null,
        agent: from?.agent ?? null,
        conversation: from?.conversation ?? null,
      })
    : Promise.resolve<ChatEvent[]>([]);

// Browser tabs.

export type BrowserEvent =
  | { kind: 'url'; label: string; url: string; loading: boolean }
  | { kind: 'title'; label: string; title: string }
  | { kind: 'newTab'; label: string; url: string };

export type Bounds = { x: number; y: number; width: number; height: number };

/** `radius` rounds the view's corners: a native view ignores the page's CSS. */
export async function browserOpen(label: string, url: string, bounds: Bounds, radius?: number): Promise<string> {
  if (!native) needsApp();
  return invoke('browser_open', { label, url, ...bounds, radius: radius ?? null });
}
/** Hiding resolves to whether the page had the keyboard (it goes to AVA's page meanwhile; `focus` gives it back). */
export const browserBounds = (label: string, bounds: Bounds, visible: boolean) =>
  invoke<boolean>('browser_bounds', { label, ...bounds, visible });
/** A still picture of the page as it shows (a `data:` address), shown in its place while something covers it. */
/** `width`: the view's width in points, the picture's width (at the screen's scale). */
export const browserSnapshot = (label: string, width: number) =>
  native ? invoke<string | null>('browser_snapshot', { label, width }) : Promise.resolve(null);
export type BrowserAction = 'back' | 'forward' | 'reload' | 'stop' | 'devtools' | 'focus' | 'navigate';
export const browserGo = (label: string, action: BrowserAction, url?: string) =>
  invoke<void>('browser_go', { label, action, url: url ?? null });
export const browserClose = (label: string) => (native ? invoke<void>('browser_close', { label }) : Promise.resolve());

/**
 * Runs `body`, the body of a function, in a browser tab's page and gives back what it returns (through JSON; null when
 * the page did not answer). In a plain browser the tab is an iframe: only a page of this app's own can be reached.
 */
export async function browserEval<T>(label: string, body: string): Promise<T | { error: string } | null> {
  if (native) return invoke<T | { error: string } | null>('browser_eval', { label, body });
  const page = document.querySelector<HTMLIFrameElement>(`iframe[data-browser="${CSS.escape(label)}"]`)?.contentWindow;
  try {
    const evaluate: unknown = page && Reflect.get(page, 'eval');
    if (typeof evaluate !== 'function') return null;
    const value: unknown = evaluate.call(page, `(() => { ${body}\n})()`);
    const parsed: T | null = JSON.parse(JSON.stringify(value ?? null));
    return parsed;
  } catch (e) {
    return { error: String(e) };
  }
}

export function onBrowserEvent(handler: (event: BrowserEvent) => void): Promise<UnlistenFn> {
  if (!native) return Promise.resolve(() => {});
  return listen<BrowserEvent>('browser', (e) => handler(e.payload));
}

/** The http address of a file of the project, from AVA's own small server. */
export async function serveFile(projectId: string, path: string): Promise<string> {
  if (!native) return `http://localhost:5173/${path}`;
  return invoke('serve_file', { projectId, path });
}

// Docker.

export type DockerPort = { host: number; container: number };
export type DockerContainer = {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: DockerPort[];
  composeProject: string | null;
  composeService: string | null;
  /** Started from the project's files. */
  inProject: boolean;
};
export type DockerImage = {
  id: string;
  repository: string;
  tag: string;
  size: string;
  created: string;
  inUse: boolean;
  inProject: boolean;
};
export type DockerVolume = { name: string; driver: string; composeProject: string | null; inProject: boolean };
export type DockerNetwork = { id: string; name: string; driver: string; builtin: boolean; inProject: boolean };
/** The project's Dockerfiles and Compose files (paths relative to `root`), and the Compose projects they make. */
export type DockerScope = {
  root: string;
  files: { path: string; kind: 'dockerfile' | 'compose' }[];
  composeProjects: string[];
};
/** What a running container uses at one moment; sizes in bytes, CPU in percent of one core. */
export type DockerStats = {
  id: string;
  cpu: number;
  memory: number;
  memoryLimit: number;
  netRx: number;
  netTx: number;
  diskRead: number;
  diskWrite: number;
  pids: number;
};
export type DockerOverview = {
  error: string | null;
  containers: DockerContainer[];
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
  scope: DockerScope | null;
};
export type DockerKind = 'container' | 'compose' | 'composefile' | 'image' | 'volume' | 'network' | 'system';

export async function dockerOverview(projectId: string | null = null): Promise<DockerOverview> {
  if (!native) return SAMPLE_DOCKER;
  return invoke('docker_overview', { projectId });
}

export async function dockerStats(): Promise<DockerStats[]> {
  if (!native) return sampleStats();
  return invoke('docker_stats');
}

let sampleNet = 0;
function sampleStats(): DockerStats[] {
  sampleNet += 1;
  const wave = (base: number, spread: number, phase: number) =>
    Math.max(0, base + spread * Math.sin(Date.now() / 4000 + phase) + spread * 0.6 * (Math.random() - 0.5));
  return SAMPLE_DOCKER.containers
    .filter((c) => c.state === 'running')
    .map((c, i) => ({
      id: c.id,
      cpu: wave([12, 3, 0.8][i] ?? 1, [8, 2, 0.5][i] ?? 1, i),
      memory: wave([310, 92, 14][i] ?? 20, [24, 6, 2][i] ?? 2, i) * 1024 * 1024,
      memoryLimit: 4 * 1024 * 1024 * 1024,
      netRx: sampleNet * ([42_000, 9_000, 3_000][i] ?? 1000) * (1 + Math.random()),
      netTx: sampleNet * ([18_000, 12_000, 2_000][i] ?? 1000) * (1 + Math.random()),
      diskRead: 120e6,
      diskWrite: 30e6,
      pids: [24, 9, 5][i] ?? 3,
    }));
}
export async function dockerAction(kind: DockerKind, target: string, action: string): Promise<void> {
  if (!native) return;
  return invoke('docker_action', { kind, target, action });
}

// Simulators and emulators.

/** settings.json: the device the Simulator tab opens on, the address it offers, and how often it reads the screen. */
export const SIMULATOR_DEVICE_KEY = 'simulator.device';
export const SIMULATOR_ADDRESS_KEY = 'simulator.address';
export const SIMULATOR_REFRESH_KEY = 'simulator.refreshMs';
export const DEFAULT_ADDRESS = 'localhost:3000';
export const DEFAULT_REFRESH_MS = 300;

export type SimulatorDevice = {
  id: string;
  name: string;
  platform: 'ios' | 'android';
  runtime: string;
  form: 'phone' | 'tablet';
  state: 'booted' | 'booting' | 'shutdown';
};
export type SimulatorOverview = {
  devices: SimulatorDevice[];
  missing: string[];
  available: boolean;
  /** Xcode's developer folder, when its simulators can be listed. */
  xcode: string | null;
  /** The Android SDK's folder, where adb was found. */
  androidSdk: string | null;
};

const NO_ANDROID_SAMPLE =
  'Android emulators need the Android SDK: install Android Studio, then create a device in its Device Manager.';

/** The demo's two iPhones: the first starts shut down, and booting it in the demo only flips its state. */
const sampleSimulators: SimulatorDevice[] = [
  { id: 'demo-iphone', name: 'iPhone 16 Pro', platform: 'ios', runtime: 'iOS 18.6', form: 'phone', state: 'booted' },
  { id: 'demo-iphone-se', name: 'iPhone 16e', platform: 'ios', runtime: 'iOS 18.6', form: 'phone', state: 'shutdown' },
];

export async function simulatorOverview(): Promise<SimulatorOverview> {
  if (!native) {
    return {
      devices: sampleSimulators,
      missing: [NO_ANDROID_SAMPLE],
      available: true,
      xcode: '/Applications/Xcode.app/Contents/Developer',
      androidSdk: null,
    };
  }
  return invoke('simulator_overview');
}

export async function simulatorAction(device: SimulatorDevice, action: 'boot' | 'shutdown'): Promise<void> {
  if (!native) {
    const sample = sampleSimulators.find((d) => d.id === device.id);
    if (sample) sample.state = action === 'boot' ? 'booted' : 'shutdown';
    return;
  }
  return invoke('simulator_action', { id: device.id, platform: device.platform, action });
}

export async function simulatorOpenUrl(device: SimulatorDevice, url: string): Promise<void> {
  if (!native) return;
  return invoke('simulator_open_url', { id: device.id, platform: device.platform, url });
}

/** The screen as a data URL. */
export async function simulatorScreenshot(device: SimulatorDevice): Promise<string> {
  if (!native) return sampleScreen(device);
  return invoke('simulator_screenshot', { id: device.id, platform: device.platform });
}

export async function simulatorOpenApp(): Promise<void> {
  if (!native) return;
  return invoke('simulator_open_app');
}

/** A drawn stand-in for the demo: a storefront's home screen, in theme-neutral greys and one blue. */
function sampleScreen(device: SimulatorDevice): string {
  const [w, h] = device.form === 'tablet' ? [820, 1180] : [390, 844];
  const cards = [0, 1, 2]
    .map(
      (i) =>
        `<rect x="20" y="${300 + i * 150}" width="${w - 40}" height="130" rx="16" fill="#f1f3f5"/>` +
        `<rect x="36" y="${316 + i * 150}" width="98" height="98" rx="12" fill="#d9dee3"/>` +
        `<rect x="150" y="${330 + i * 150}" width="140" height="12" rx="6" fill="#adb5bd"/>` +
        `<rect x="150" y="${356 + i * 150}" width="90" height="10" rx="5" fill="#ced4da"/>` +
        `<rect x="150" y="${392 + i * 150}" width="60" height="16" rx="8" fill="#3b82f6"/>`,
    )
    .join('');
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<rect width="${w}" height="${h}" fill="#ffffff"/>` +
    `<rect x="20" y="70" width="160" height="22" rx="8" fill="#212529"/>` +
    `<rect x="20" y="110" width="${w - 40}" height="44" rx="12" fill="#f1f3f5"/>` +
    `<rect x="20" y="176" width="${w - 40}" height="96" rx="16" fill="#3b82f6"/>` +
    `<rect x="40" y="198" width="150" height="14" rx="7" fill="#ffffff" opacity="0.9"/>` +
    `<rect x="40" y="226" width="100" height="10" rx="5" fill="#ffffff" opacity="0.6"/>` +
    cards +
    `<rect x="${w / 2 - 66}" y="${h - 14}" width="132" height="5" rx="3" fill="#212529"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const SAMPLE_DOCKER: DockerOverview = {
  error: null,
  containers: [
    {
      id: 'a1',
      name: 'shop-web-1',
      image: 'shop-web',
      state: 'running',
      status: 'Up 2 hours',
      ports: [{ host: 3000, container: 3000 }],
      composeProject: 'shop',
      composeService: 'web',
      inProject: true,
    },
    {
      id: 'a2',
      name: 'shop-db-1',
      image: 'postgres:17',
      state: 'running',
      status: 'Up 2 hours (healthy)',
      ports: [{ host: 5432, container: 5432 }],
      composeProject: 'shop',
      composeService: 'db',
      inProject: true,
    },
    {
      id: 'a3',
      name: 'shop-worker-1',
      image: 'shop-worker',
      state: 'exited',
      status: 'Exited (1) 3 hours ago',
      ports: [],
      composeProject: 'shop',
      composeService: 'worker',
      inProject: true,
    },
    {
      id: 'a4',
      name: 'redis',
      image: 'redis:7-alpine',
      state: 'running',
      status: 'Up 5 days',
      ports: [{ host: 6379, container: 6379 }],
      composeProject: null,
      composeService: null,
      inProject: false,
    },
  ],
  images: [
    {
      id: 'i1',
      repository: 'postgres',
      tag: '17',
      size: '438MB',
      created: '2 weeks ago',
      inUse: true,
      inProject: true,
    },
    {
      id: 'i2',
      repository: 'postgres',
      tag: '16',
      size: '425MB',
      created: '3 months ago',
      inUse: false,
      inProject: false,
    },
    {
      id: 'i3',
      repository: 'redis',
      tag: '7-alpine',
      size: '41MB',
      created: '1 month ago',
      inUse: true,
      inProject: false,
    },
    {
      id: 'i4',
      repository: 'shop-web',
      tag: 'latest',
      size: '1.2GB',
      created: '2 hours ago',
      inUse: true,
      inProject: true,
    },
  ],
  volumes: [
    { name: 'shop_pgdata', driver: 'local', composeProject: 'shop', inProject: true },
    { name: 'redis-data', driver: 'local', composeProject: null, inProject: false },
  ],
  networks: [
    { id: 'n1', name: 'bridge', driver: 'bridge', builtin: true, inProject: false },
    { id: 'n2', name: 'host', driver: 'host', builtin: true, inProject: false },
    { id: 'n3', name: 'shop_default', driver: 'bridge', builtin: false, inProject: true },
  ],
  scope: {
    root: '/Users/pm/work/store-web',
    files: [
      { path: 'compose.yml', kind: 'compose' },
      { path: 'apps/web/Dockerfile', kind: 'dockerfile' },
      { path: 'apps/worker/Dockerfile', kind: 'dockerfile' },
    ],
    composeProjects: ['shop'],
  },
};

/** Claude Code's IDE link: the editor's selection, sent to the agents connected to AVA. */
export function ideSelection(selection: unknown): void {
  if (!('__TAURI_INTERNALS__' in window)) return;
  void invoke('ide_selection', { selection }).catch(() => {});
}

/** One problem as Claude Code's `getDiagnostics` reads it, VS Code's shape: lines and characters from 0. */
export type IdeDiagnostic = {
  message: string;
  severity: 'Error' | 'Warning' | 'Information' | 'Hint';
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  source?: string;
};

/** A file's problems from one source (`lint`, `lsp`), for Claude Code's `getDiagnostics`. */
export function ideDiagnostics(uri: string, source: 'lint' | 'lsp', diagnostics: IdeDiagnostic[]): void {
  if (!('__TAURI_INTERNALS__' in window)) return;
  void invoke('ide_diagnostics', { uri, source, diagnostics }).catch(() => {});
}

/** Sends lines of a file to Claude Code as an @-mention (lines from 0); how many agents got it. */
export async function ideAtMention(
  filePath: string,
  lineStart: number | null,
  lineEnd: number | null,
): Promise<number> {
  if (!('__TAURI_INTERNALS__' in window)) return 0;
  return invoke<number>('ide_at_mention', { filePath, lineStart, lineEnd }).catch(() => 0);
}

/** The project's folder and the open files, for Claude Code's IDE link. */
export function ideWorkspace(folders: string[], editors: unknown[]): void {
  if (!('__TAURI_INTERNALS__' in window)) return;
  void invoke('ide_workspace', { folders, editors }).catch(() => {});
}

/** Claude Code asked AVA to open a file. */
/** Claude Code proposes changes to a file: AVA shows the diff until the user answers. */
export type IdeDiff = { tab: string; path: string; contents: string };

function isIdeDiff(value: unknown): value is IdeDiff {
  return (
    typeof value === 'object' &&
    value !== null &&
    'tab' in value &&
    typeof value.tab === 'string' &&
    'path' in value &&
    typeof value.path === 'string' &&
    'contents' in value &&
    typeof value.contents === 'string'
  );
}

export function onIdeDiff(open: (diff: IdeDiff) => void, close: (tab: string) => void): () => void {
  if (!('__TAURI_INTERNALS__' in window)) {
    // The in-browser demo has no Claude Code: a proposal comes as an `ava:demo-diff` event, to see the review.
    const demo = (event: Event) => {
      if (event instanceof CustomEvent && isIdeDiff(event.detail)) open(event.detail);
    };
    window.addEventListener('ava:demo-diff', demo);
    return () => window.removeEventListener('ava:demo-diff', demo);
  }
  const stops: UnlistenFn[] = [];
  let gone = false;
  const keep = (stop: UnlistenFn) => (gone ? stop() : stops.push(stop));
  void listen<IdeDiff>('ide-open-diff', (event) => open(event.payload)).then(keep);
  void listen<string>('ide-close-diff', (event) => close(event.payload)).then(keep);
  return () => {
    gone = true;
    for (const stop of stops) stop();
  };
}

/** The user's answer to a diff: the text to keep, or `null` to reject it. */
export function ideDiff(tab: string, contents: string | null): void {
  if (native) void invoke('ide_diff', { tab, contents }).catch(() => {});
}

export function onIdeOpenFile(handler: (path: string) => void): () => void {
  if (!('__TAURI_INTERNALS__' in window)) return () => {};
  let stop: UnlistenFn | null = null;
  let gone = false;
  void listen<{ path: string }>('ide-open-file', (event) => handler(event.payload.path)).then((unlisten) => {
    if (gone) unlisten();
    else stop = unlisten;
  });
  return () => {
    gone = true;
    stop?.();
  };
}

export type SharedEvent = { kind: 'changed' | 'removed' | 'joined'; projectId: string };

/**
 * A shared project's live state changed (`changed`), the user was removed from one (`removed`), or a request to join
 * was approved (`joined`).
 */
export function onSharedEvent(handler: (event: SharedEvent) => void): () => void {
  if (!('__TAURI_INTERNALS__' in window)) {
    const listener = (event: Event) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the sample backend sends a SharedEvent
      if (event instanceof CustomEvent) handler(event.detail as SharedEvent);
    };
    window.addEventListener('ava-sample-shared', listener);
    return () => window.removeEventListener('ava-sample-shared', listener);
  }
  const stops: UnlistenFn[] = [];
  let gone = false;
  const keep = (unlisten: UnlistenFn) => {
    if (gone) unlisten();
    else stops.push(unlisten);
  };
  void listen<string>('shared-changed', (e) => handler({ kind: 'changed', projectId: e.payload })).then(keep);
  void listen<string>('shared-removed', (e) => handler({ kind: 'removed', projectId: e.payload })).then(keep);
  void listen<string>('shared-joined', (e) => handler({ kind: 'joined', projectId: e.payload })).then(keep);
  return () => {
    gone = true;
    for (const stop of stops) stop();
  };
}

/** A project changed outside the UI (an agent, through the boards' MCP server). */
export function onProjectChanged(handler: (project: Project) => void): () => void {
  if (!('__TAURI_INTERNALS__' in window)) {
    // The browser preview's sample backend says so with a DOM event.
    const listener = (event: Event) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the sample backend sends a Project
      if (event instanceof CustomEvent) handler(event.detail as Project);
    };
    window.addEventListener('ava-sample-project', listener);
    return () => window.removeEventListener('ava-sample-project', listener);
  }
  let stop: UnlistenFn | null = null;
  let gone = false;
  void listen<Project>('project-changed', (event) => handler(event.payload)).then((unlisten) => {
    if (gone) unlisten();
    else stop = unlisten;
  });
  return () => {
    gone = true;
    stop?.();
  };
}
