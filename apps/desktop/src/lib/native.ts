import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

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
): Promise<number> {
  if (!native) needsApp();
  const output = new Channel<ArrayBuffer | number[]>();
  output.onmessage = (data) => onData(data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data));
  return invoke('terminal_open', { projectId, command, agent, dir, cols, rows, output });
}

export const terminalWrite = (id: number, data: string) => invoke<void>('terminal_write', { id, data });
export const terminalResize = (id: number, cols: number, rows: number) =>
  invoke<void>('terminal_resize', { id, cols, rows });
export const terminalClose = (id: number) => invoke<void>('terminal_close', { id });

export function onTerminalExit(handler: (id: number, code: number | null) => void): Promise<UnlistenFn> {
  if (!native) return Promise.resolve(() => {});
  return listen<{ id: number; code: number | null }>('terminal-exit', (e) => handler(e.payload.id, e.payload.code));
}

// Browser tabs.

export type BrowserEvent =
  | { kind: 'url'; label: string; url: string; loading: boolean }
  | { kind: 'title'; label: string; title: string }
  | { kind: 'newTab'; label: string; url: string };

export type Bounds = { x: number; y: number; width: number; height: number };

export async function browserOpen(label: string, url: string, bounds: Bounds): Promise<string> {
  if (!native) needsApp();
  return invoke('browser_open', { label, url, ...bounds });
}
export const browserBounds = (label: string, bounds: Bounds, visible: boolean) =>
  invoke<void>('browser_bounds', { label, ...bounds, visible });
export type BrowserAction = 'back' | 'forward' | 'reload' | 'stop' | 'devtools' | 'navigate';
export const browserGo = (label: string, action: BrowserAction, url?: string) =>
  invoke<void>('browser_go', { label, action, url: url ?? null });
export const browserClose = (label: string) => (native ? invoke<void>('browser_close', { label }) : Promise.resolve());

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
};
export type DockerImage = {
  id: string;
  repository: string;
  tag: string;
  size: string;
  created: string;
  inUse: boolean;
};
export type DockerVolume = { name: string; driver: string; composeProject: string | null };
export type DockerNetwork = { id: string; name: string; driver: string; builtin: boolean };
export type DockerOverview = {
  error: string | null;
  containers: DockerContainer[];
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
};
export type DockerKind = 'container' | 'compose' | 'image' | 'volume' | 'network' | 'system';

export async function dockerOverview(): Promise<DockerOverview> {
  if (!native) return SAMPLE_DOCKER;
  return invoke('docker_overview');
}
export async function dockerAction(kind: DockerKind, target: string, action: string): Promise<void> {
  if (!native) return;
  return invoke('docker_action', { kind, target, action });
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
    },
  ],
  images: [
    { id: 'i1', repository: 'postgres', tag: '17', size: '438MB', created: '2 weeks ago', inUse: true },
    { id: 'i2', repository: 'postgres', tag: '16', size: '425MB', created: '3 months ago', inUse: false },
    { id: 'i3', repository: 'redis', tag: '7-alpine', size: '41MB', created: '1 month ago', inUse: true },
    { id: 'i4', repository: 'shop-web', tag: 'latest', size: '1.2GB', created: '2 hours ago', inUse: true },
  ],
  volumes: [
    { name: 'shop_pgdata', driver: 'local', composeProject: 'shop' },
    { name: 'redis-data', driver: 'local', composeProject: null },
  ],
  networks: [
    { id: 'n1', name: 'bridge', driver: 'bridge', builtin: true },
    { id: 'n2', name: 'host', driver: 'host', builtin: true },
    { id: 'n3', name: 'shop_default', driver: 'bridge', builtin: false },
  ],
};
