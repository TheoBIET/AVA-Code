import type { ColumnCategory, TaskPriority, TaskStatus, TaskType } from '@ava/ui';

/**
 * The sync server's admin API (`apps/sync-server/src/console.rs`): `/api/admin/*`, JSON, the admin session in a
 * cookie. Every change sends the session's CSRF token (from `state`) in `X-CSRF-Token`.
 */

export type Mode = 'dev' | 'setup' | 'signin' | 'admin';

export type ServerState = {
  mode: Mode;
  login?: string;
  csrf?: string;
  owner?: string | null;
  version: string;
  /** The GitLab instance admins may sign in with too, when the server has an application on it. */
  gitlab?: string | null;
};

export type Provider = 'github' | 'gitlab';

/** A GitHub (or GitLab) sign-in under way: the code to enter there, then done or failed. */
export type DeviceStep =
  | { status: 'none' }
  | { status: 'waiting'; userCode: string; verificationUri: string; provider?: Provider }
  | { status: 'failed'; error: string }
  | { status: 'done'; login: string };

export type Role = 'owner' | 'member' | 'viewer';

export type Claim = {
  project: string;
  projectName: string | null;
  task: string;
  taskTitle: string | null;
  login: string;
  /** `claude`, `codex`… or empty when a person holds it. */
  agent: string;
  /** The branch or worktree. */
  session: string;
  at: number;
  heartbeat: number;
};

export type ActivityItem = {
  at: number;
  kind: 'audit' | 'task';
  actor: string;
  agent: string | null;
  action: string;
  project: string | null;
  projectName: string | null;
  task: string | null;
  taskTitle: string | null;
  from: string | null;
  to: string | null;
  detail: string;
};

export type CostEntry = { key: string; label: string | null; cost: number };

export type ByStatus = Partial<Record<TaskStatus, number>>;

export type Overview = {
  counts: { projects: number; people: number; tasks: number; admins: number; allowed: number; working: number };
  tasks: ByStatus;
  working: Claim[];
  costs: {
    collects: boolean;
    days: number;
    total: number;
    today: number;
    tokens: number;
    byDay: { day: string; cost: number; claude: number; codex: number }[];
    projects: CostEntry[];
    people: CostEntry[];
  };
  activity: ActivityItem[];
};

export type ProjectSummary = {
  id: string;
  name: string;
  repo: string | null;
  createdAt: number;
  members: { login: string; role: Role }[];
  tasks: number;
  byStatus: ByStatus;
  working: number;
  lastActivity: number | null;
  cost: number;
};

export type UsageRow = {
  day: string;
  agent: string;
  model: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  project?: string;
  login?: string;
};

export type BoardTask = {
  id: string;
  title: string | null;
  status: TaskStatus | null;
  priority: TaskPriority | null;
  type: TaskType | null;
  assignees: string[] | null;
  number: number | null;
  updatedAt: number | null;
};

/** A column of a shared board's own workflow (AVA's `workflow.rs`). */
export type BoardColumn = {
  id: string;
  name: string;
  colour?: string | null;
  category: ColumnCategory;
  hidden?: boolean;
};

export type ProjectDetail = {
  project: { id: string; name: string; repo: string | null; createdAt: number };
  members: { login: string; role: Role }[];
  requests: { login: string; canPush: boolean; at: number }[];
  tasks: BoardTask[];
  /** The board's columns as its members' AVA keeps them; empty for the default eight. */
  workflow?: BoardColumn[];
  byStatus: ByStatus;
  working: Claim[];
  activity: ActivityItem[];
  usage: UsageRow[];
};

export type Person = {
  login: string;
  admin: boolean;
  owner: boolean;
  allowed: boolean;
  projects: { id: string; name: string | null; role: Role }[];
  lastSeen: number | null;
  actions: number;
  done: number;
  working: number;
  cost: number;
};

export type Settings = {
  collectsUsage: boolean;
  usageRows: number;
  owner: string | null;
  admins: { login: string; owner: boolean; addedBy: string; at: number }[];
  allowed: { entry: string; addedBy: string; at: number }[];
  dev: boolean;
};

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

let csrf = '';
/** Called when the server says the session is gone: the app shows sign-in again. */
let onSignedOut: () => void = () => {};

export function setSession(token: string, signedOut: () => void) {
  csrf = token;
  onSignedOut = signedOut;
}

type Query = Record<string, string | number | null | undefined>;

function url(path: string, query?: Query): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== null && value !== undefined && value !== '') params.set(key, String(value));
  }
  const search = params.toString();
  return `/api/admin/${path}${search ? `?${search}` : ''}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function request<T>(method: string, path: string, options: { query?: Query; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (method !== 'GET') headers['x-csrf-token'] = csrf;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  let response: Response;
  try {
    response = await fetch(url(path, options.query), {
      method,
      headers,
      credentials: 'same-origin',
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError('The server did not answer. Check your connection.', 0);
  }
  const data: unknown = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      isRecord(data) && typeof data.error === 'string' ? data.error : `The server answered ${response.status}.`;
    const code = isRecord(data) && typeof data.code === 'string' ? data.code : undefined;
    if (response.status === 401 && code === 'signed-out') onSignedOut();
    throw new ApiError(message, response.status, code);
  }
  // The server's own JSON, typed by the endpoint it came from.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return data as T;
}

export const api = {
  state: () => request<ServerState>('GET', 'state'),
  setup: (code: string, provider: Provider = 'github') =>
    request<DeviceStep>('POST', 'setup', { body: { code, provider } }),
  login: (provider: Provider = 'github') => request<DeviceStep>('POST', 'login', { body: { provider } }),
  device: () => request<DeviceStep>('GET', 'device'),
  logout: () => request<void>('POST', 'logout'),
  overview: () => request<Overview>('GET', 'overview'),
  projects: () => request<{ projects: ProjectSummary[]; costDays: number }>('GET', 'projects'),
  project: (id: string) => request<ProjectDetail>('GET', `projects/${encodeURIComponent(id)}`),
  people: () => request<{ people: Person[]; orgs: string[]; costDays: number }>('GET', 'people'),
  costs: (query: { from?: string; to?: string; project?: string; login?: string; agent?: string; model?: string }) =>
    request<{ collects: boolean; rows: UsageRow[]; projects: { id: string; name: string }[] }>('GET', 'costs', {
      query,
    }),
  activity: (query: { before?: number; limit?: number; project?: string; login?: string; kind?: string }) =>
    request<{ items: ActivityItem[]; more: boolean }>('GET', 'activity', { query }),
  settings: () => request<Settings>('GET', 'settings'),
  setCollect: (on: boolean) => request<Settings>('PUT', 'settings', { body: { collectUsage: on } }),
  allow: (entry: string) => request<Settings>('POST', 'allowed', { body: { entry } }),
  disallow: (entry: string) => request<Settings>('DELETE', 'allowed', { query: { entry } }),
  addAdmin: (login: string) => request<Settings>('POST', 'admins', { body: { login } }),
  removeAdmin: (login: string) => request<Settings>('DELETE', 'admins', { query: { login } }),
  deleteUsage: () => request<Settings>('DELETE', 'usage'),
};
