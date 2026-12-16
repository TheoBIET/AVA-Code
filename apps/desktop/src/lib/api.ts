import type {
  AgentKind,
  AvaLook,
  ColumnCategory,
  Presence,
  TaskPriority,
  TaskStatus,
  TaskType,
} from '@ava/ui/types.ts';
import { Channel, invoke, isTauri } from '@tauri-apps/api/core';

import { browserBackend } from './browserBackend';
import type { CloudflareBackend } from './cloudflare';
import type {
  CanvasState,
  Change,
  DesignServerConfig,
  HistoryItem,
  NewFrame,
  Picked,
  ServerStatus,
  SourcePlace,
  SourceWrite,
} from './design/types';
import type { LintResult } from './diagnostics';
import type { EditorConfig } from './editorOptions';
import type { CatalogIntegration } from './integrations';
import type { LspSession } from './lsp';
import type { FileOperation } from './lspProtocol';
import type { ProjectProblems } from './projectProblems';

// The agents, presences and task fields the shared components (`@ava/ui`) read, re-exported for the rest of the app.
export { AGENT_NAMES } from '@ava/ui/types.ts';
export type { AgentKind, ColumnCategory, Presence, TaskPriority, TaskStatus, TaskType } from '@ava/ui/types.ts';

/** A code repository a service is linked to: GitHub, or GitLab on any host. */
/** What an AI provider of the Code tab can do (`ai.rs`): the editor offers only these. */
export type AiCapabilities = {
  inlineCompletion: boolean;
  fillInMiddle: boolean;
  cycling: boolean;
  inlineEditing: boolean;
  streaming: boolean;
  multiFileEditing: boolean;
  chat: boolean;
  codeActions: boolean;
};

export type AiProviderId = 'cursor' | 'github-copilot' | 'claude' | 'codex' | 'ollama';

export type AiProvider = {
  id: AiProviderId;
  name: string;
  capabilities: AiCapabilities;
  detail: string;
  /** What leaves the Mac, and to whom. */
  sends: string;
};

export type AiProviderStatus = {
  installed: boolean;
  /** Null when AVA cannot tell. */
  signedIn: boolean | null;
  account: string | null;
  error: string | null;
};

/** GitHub's device sign-in: the code to enter on its page. */
export type CopilotDeviceCode = { userCode: string; verificationUri: string; command: unknown };

/** One of Copilot's ghost-text suggestions: the text replaces `range` (LSP positions, UTF-16). */
export type CopilotItem = {
  insertText: string;
  range?: { start: { line: number; character: number }; end: { line: number; character: number } };
  command?: unknown;
};

/** keybindings.json, beside settings.json: the user's shortcuts. */
export type KeybindingsFile = { path: string; entries: unknown[]; error: string | null; modified: number };

/** Another editor's keybindings.json (VS Code, Cursor, Windsurf), to import. */
export type EditorKeybindings = { app: string; name: string; path: string; entries: unknown[]; error: string | null };

/** A token colour rule of a VS Code theme (TextMate scopes). */
export type TokenColor = {
  name?: string;
  scope?: string | string[];
  settings?: { foreground?: string; background?: string; fontStyle?: string };
};

/** A VS Code colour theme, imported into AVA's `themes/` folder. */
export type VsCodeTheme = {
  id: string;
  name: string;
  /** Empty when the file did not say: AVA guesses from its background. */
  type: 'dark' | 'light' | '';
  colors: Record<string, string>;
  tokenColors: TokenColor[];
  source: string;
};

/** A colour theme an installed editor has (an extension's, or the editor's own). */
export type InstalledTheme = { editor: string; extension: string; label: string; uiTheme: string; path: string };

/** A file, a suite or a test of the Testing view. */
export type TestNode = {
  id: string;
  label: string;
  kind: 'file' | 'suite' | 'test';
  /** From the project's folder. */
  file: string;
  line: number | null;
  /** What the runner selects it by. */
  name: string;
  /** Cargo: the package and target, `ava|lib`. */
  group: string | null;
  children: TestNode[];
};

export type TestRunnerKind = 'vitest' | 'jest' | 'pytest' | 'cargo';

export type TestRunner = {
  id: string;
  kind: TestRunnerKind;
  /** From the project's folder; empty for the folder itself. */
  dir: string;
  items: TestNode[];
  error: string | null;
};

/** What to run: a file, or tests by name (`exact`, else a suite and what is in it). */
export type TestTarget = { file: string | null; name: string | null; exact: boolean; group: string | null };

export type TestRunOutput = { code: number | null; output: string; report: string | null; stopped: boolean };

/** A breakpoint: a line of a file (from the project's folder), maybe with a condition, a hit count or a log message. */
export type Breakpoint = {
  path: string;
  line: number;
  condition?: string | null;
  hitCondition?: string | null;
  logMessage?: string | null;
  enabled: boolean;
};

export type DebugAdapterId = 'node' | 'lldb' | 'python';

/** A way to start debugging, from launch.json or made by AVA; `config` as written, its variables not filled. */
export type DebugConfig = {
  name: string;
  type: string;
  request: string;
  adapter: DebugAdapterId | null;
  source: 'launch.json' | 'generated';
  config: Record<string, unknown>;
};

export type DebugConfigurations = { configs: DebugConfig[]; notes: string[]; launchJson: boolean };

export type DebugAdapterStatus = {
  id: DebugAdapterId;
  name: string;
  installed: boolean;
  plan: { how: string; blocked: string | null };
  /** What it can stop on, as the version AVA installs announces it: shown before a session of it runs. */
  exceptionFilters: ExceptionFilter[];
};

/** A kind of exception an adapter can stop on (caught, uncaught…). */
export type ExceptionFilter = { filter: string; label: string; description?: string; default?: boolean };

/** A process of the user's, to attach to; `command` may be a title it gave itself. */
export type DebugProcess = { pid: number; name: string; command: string; elapsed: number; node: boolean };

/** What a debug session says: it started (`session`), the adapter's capabilities, a DAP event, breakpoints taken, it ended. */
export type DapMessage =
  | {
      kind: 'session';
      session: string;
      parent: string | null;
      name: string;
      root: string;
      adapter: DebugAdapterId;
      /** AVA joined a program already running: stopping leaves it alive. */
      attached: boolean;
    }
  | { kind: 'capabilities'; session: string; capabilities: Record<string, unknown> }
  | { kind: 'event'; session: string; event: string; body: Record<string, unknown> | null }
  | {
      kind: 'breakpoints';
      session: string;
      path: string;
      breakpoints: {
        line: number;
        id: number | null;
        verified: boolean;
        actual: number | null;
        message: string | null;
      }[];
    }
  | { kind: 'ended'; session: string };

/** An AVA as the 3D kit's parts (without the background): a bot's, the companion's. */
export type { AvaLook };

/** The companion: the AVA of its own (the app icon's when unset), and the time spent with it. */
export type Companion = {
  ava: AvaLook | null;
  /** Day → who → seconds. */
  time: Record<string, Record<string, number>>;
};

/** Where a repository lives: github.com, a GitLab (gitlab.com or self-hosted), or a GitHub Enterprise on its own host. */
export type RepoProvider = 'github' | 'gitlab' | 'githubEnterprise';

export type Repo = {
  provider: RepoProvider;
  /** The repository's web page. */
  url: string;
  host: string;
  /** Owner or group(s), then the repository, e.g. `acme/platform/api`. */
  path: string;
};

/** The linked GitHub account. Its token stays with the GitHub CLI; the backend asks `gh` for it. */
export type GitHubAccount = {
  login: string;
  name: string | null;
  avatarUrl: string;
};

/** Whether the GitHub CLI (`gh`) can link an account. */
export type GitHubCliStatus = 'notInstalled' | 'signedOut' | 'ready';

/** A linked GitLab account, one per host. Its token stays with the GitLab CLI; the backend asks `glab` for it. */
export type GitLabAccount = {
  /** `gitlab.com` or a self-hosted instance's host. */
  host: string;
  login: string;
  name: string | null;
  avatarUrl: string;
  webUrl: string;
};

/** The GitLab CLI: installed or not, and the hosts it knows, signed in or not. */
export type GitLabCliState = { installed: boolean; hosts: { host: string; signedIn: boolean }[] };

/** Whether the Railway CLI is installed and signed in: AVA uses its login and stores no token. */
export type RailwayCliStatus = 'notInstalled' | 'signedOut' | 'ready';

export type RailwayProject = { id: string; name: string };

export type RailwayService = {
  id: string;
  name: string;
  /** Railway's deployment status: SUCCESS, DEPLOYING, BUILDING, FAILED, CRASHED, SLEEPING… */
  status: string | null;
  url: string | null;
  /** ISO 8601. */
  deployedAt: string | null;
  /** The latest deployment: the Overview's Railway plate opens its logs. */
  deploymentId?: string | null;
};

export type RailwayEnvironment = { id: string; name: string; services: RailwayService[] };
export type RailwayOverview = { name: string; environments: RailwayEnvironment[] };

/** A volume mounted on a service. */
export type RailwayVolume = {
  mountPath: string;
  sizeMb: number | null;
  usedMb: number | null;
  state: string | null;
};

/** One node of an environment's canvas. Volumes hang under their service (`serviceId`). */
export type RailwayNode = {
  id: string;
  kind: 'service' | 'database' | 'volume';
  name: string;
  /** What a database runs: postgres, mysql, mariadb, redis, mongodb, clickhouse, minio. */
  engine: string | null;
  image: string | null;
  /** owner/name on GitHub. */
  repo: string | null;
  status: string | null;
  deploymentId: string | null;
  deployedAt: string | null;
  domains: string[];
  /** The service's variables, by name only: AVA never reads their values. */
  variables: string[];
  serviceId: string | null;
  volume: RailwayVolume | null;
  /** The automatic layout: its column, and its place in it. */
  layer: number;
  row: number;
};

/** `from` reads `to`'s variables (`${{Postgres.DATABASE_URL}}`), or a volume (`to`) is mounted on `from`. */
export type RailwayEdge = { from: string; to: string; variables: string[] };
export type RailwayCanvas = { nodes: RailwayNode[]; edges: RailwayEdge[] };

export type RailwayDeployment = {
  id: string;
  /** SUCCESS, FAILED, CRASHED, BUILDING, DEPLOYING, REMOVED… */
  status: string;
  createdAt: string;
  /** When it succeeded or failed, for its duration. */
  finishedAt: string | null;
  commitHash: string | null;
  commitMessage: string | null;
  author: string | null;
  branch: string | null;
  reason: string | null;
  canRedeploy: boolean;
  canRollback: boolean;
};
export type RailwayDeploymentPage = { deployments: RailwayDeployment[]; next: string | null };

export type RailwayLogLine = { timestamp: string; message: string; severity: 'info' | 'warn' | 'error' | 'debug' };
export type RailwayLogKind = 'build' | 'deploy';
export type RailwayAction = 'redeploy' | 'restart' | 'rollback';

/** A service's last 24 hours, one value every half hour. */
export type RailwayServiceMetrics = { cpu: number[]; memory: number[]; networkRx: number[]; networkTx: number[] };

export type RailwayTotal = {
  kind: 'cpu' | 'memory' | 'network' | 'disk';
  used: number;
  /** US dollars at Railway's prices. */
  cost: number;
  /** At the end of the period, as Railway estimates. */
  estimated: number | null;
  estimatedCost: number | null;
};

export type RailwayUsage = {
  /** ISO 8601: the first day of the period. */
  since: string;
  /** One value per day since then. */
  cpu: number[];
  memory: number[];
  networkRx: number[];
  networkTx: number[];
  cost: number[];
  totals: RailwayTotal[];
};

export type GitHubRepo = {
  name: string;
  fullName: string;
  url: string;
  description: string | null;
  private: boolean;
  /** ISO 8601. */
  pushedAt: string | null;
  /** ISO 8601: an organization's repositories made after it was followed are suggested. */
  createdAt?: string | null;
  archived?: boolean;
  fork?: boolean;
};

/** An account repositories can be listed from: the user's own, or one of their organizations. */
export type GitHubOwner = { login: string; name: string | null; avatarUrl: string; kind: 'user' | 'org' | 'group' };

/** The GitHub organization (or account), or the GitLab group, a project follows: its repositories can be brought in. */
export type OrgLink = {
  provider: 'github' | 'gitlab';
  /** The GitLab instance; absent for GitHub. */
  host?: string | null;
  /** A GitHub login, or a GitLab group's full path (`acme/platform`). */
  login: string;
  /** When it was followed (ms): repositories created after are suggested. */
  linkedAt: number;
  /** Repositories (`owner/name`) not to suggest again. */
  dismissed: string[];
};

/** What using a parent folder would change for a project of several repositories: nothing moves on disk. */
export type FolderPlan = {
  current: string | null;
  proposed: string;
  /** The proposed folder does not exist yet: it is made. */
  create: boolean;
  repos: { serviceId: string; name: string; folder: string | null; inside: boolean }[];
};

export type NewService = { name: string; repoUrl: string };

export type Ecosystem = 'node' | 'rust' | 'python' | 'go';

/** What a `package.json`, `Cargo.toml`, `pyproject.toml` or `go.mod` says. */
export type Manifest = {
  /** The folder in the repository, `''` at its root. */
  path: string;
  ecosystem: Ecosystem;
  name: string | null;
  version: string | null;
  description: string | null;
  /** Frameworks found in the dependencies. */
  stack: string[];
};

/** A monorepo's tool and packages. */
export type Workspace = { tool: string; packages: Manifest[] };

export type Service = {
  id: string;
  name: string;
  repo: Repo | null;
  createdAt: number;
  /** Set on a sub-service: a package of that service's monorepo. */
  parentId: string | null;
  /** The sub-service's folder in the repository. */
  path: string | null;
  manifest: Manifest | null;
  workspace: Workspace | null;
  /** When the repository was last read; null when never. */
  inspectedAt: number | null;
  /** The icon chosen for it; null shows the one of its stack. */
  icon: ServiceIcon | null;
  /** Its repository's clone on this Mac, found under the project's folder or cloned there. */
  folder?: string | null;
  /** Where its clone sits below the project's folder when that folder holds the clones (`products/shop/web`). */
  place?: string | null;
  /** The URL its clone fetches from, any host or a path on this Mac; what a missing clone is cloned from. */
  remote?: string | null;
  /** Its values of the project's properties, which its tasks read as their rollup; absent for none. */
  properties?: PropertyValues;
};

/** One of a property's options. */
export type PropertyOption = {
  /** What values store. Empty for a new option: the backend makes one. */
  id: string;
  name: string;
  /** A colour of the theme (`COLUMN_COLOURS`); absent or null for the muted one. */
  colour?: string | null;
};

/**
 * A project's own property of its tasks and services, Notion-style (`properties.rs`): a single select (one option at
 * most) or a multi-select.
 */
export type Property = {
  /** What values are keyed by. Empty for a new property: the backend makes one. */
  id: string;
  name: string;
  type: 'select' | 'multiSelect';
  options: PropertyOption[];
};

/** Where a sprint is: being planned, under way (one at a time), or over. */
export type SprintState = 'planned' | 'active' | 'closed';

/** What a member takes on in a sprint, in points. */
export type SprintLoad = {
  /** `you`, a person's id or a bot member's. */
  id: string;
  /** The points set for them; null when none was. */
  capacity: number | null;
  /** Their share of the sprint's points: a task's points split between its assignees. */
  planned: number;
  completed: number;
};

/** A day of a sprint's burndown. */
export type BurnDay = {
  /** `YYYY-MM-DD`. */
  day: string;
  /** The points not done at the day's end; null for a day still to come. */
  remaining: number | null;
  /** The straight line from the committed points to none on the last day. */
  ideal: number;
};

/** A sprint's numbers, in points from the tasks' sizes (XS 1, S 2, M 3, L 5, XL 8). */
export type SprintStats = {
  /** The points it held when it started; its points now until then. */
  committed: number;
  scope: number;
  completed: number;
  tasks: number;
  doneTasks: number;
  /** Its tasks without a size: they count for nothing. */
  unsizedTasks: number;
  /** The capacity set for its members, together. */
  capacity: number;
  members: SprintLoad[];
  unassigned: number;
  burndown: BurnDay[];
  /** Its tasks; for a closed sprint, those it had when it closed. */
  taskIds: string[];
};

export type Sprint = {
  /** Empty for a new sprint: the backend makes one. */
  id: string;
  name: string;
  /** `YYYY-MM-DD`, the first and the last day. */
  start: string;
  end: string;
  /** Markdown. */
  goal: string;
  state: SprintState;
  startedAt?: number | null;
  closedAt?: number | null;
  /** The points it held when it started. */
  committed?: number | null;
  /** Member id → the points they can take on. */
  capacity: Record<string, number>;
  /** Its numbers as they were when it closed. */
  result?: SprintStats | null;
};

/** A project's sprints and whether it uses them. */
export type Sprints = { enabled: boolean; list: Sprint[] };

/** Where a closed sprint's unfinished tasks go: a sprint, a new one that follows, or out of sprints. */
export type SprintRollover = { to: 'sprint'; sprintId: string } | { to: 'new' } | { to: 'none' };

/** Property id → the ids of the options picked, in the options' order. */
export type PropertyValues = Record<string, string[]>;

/**
 * An icon picked in the icon picker, for a service or a project: a technology's logo (a Simple Icons slug), an emoji, a
 * `@getnothing/icons` symbol (a Lucide one, picked before, still shows), or an uploaded picture (a `data:image/…` URL); `color` is `#rrggbb`.
 */
export type PickedIcon = { kind: 'tech' | 'emoji' | 'symbol' | 'image'; value: string; color: string | null };
export type ServiceIcon = PickedIcon;

/** The vault as a git repository, synced with GitHub. */
/** A changed file in source control: `M`odified, `A`dded, `D`eleted, `R`enamed (from `from`), `U`ntracked, `C`onflict. */
export type ScmChange = { path: string; letter: string; from: string | null };
export type Scm = {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  hasCommits: boolean;
  staged: ScmChange[];
  changes: ScmChange[];
  conflicts: ScmChange[];
  /** The repository's name, in a project of several. */
  repo?: string | null;
};
export type ScmAction = 'fetch' | 'pull' | 'push' | 'sync';
export type ScmBranch = { name: string; current: boolean; remote: boolean };
/** One change between two texts by lines from 0 (the end excluded): what staging a hunk or selected lines sends. */
export type LineChange = { oldFrom: number; oldTo: number; newFrom: number; newTo: number };
export type ScmRef = { name: string; kind: 'local' | 'remote' | 'tag' };
/** A commit: in a file's Timeline (`path`: the file's path then) or the graph (`refs`, `head`). */
export type ScmCommit = {
  hash: string;
  short: string;
  parents: string[];
  author: string;
  email: string;
  /** Unix seconds. */
  time: number;
  subject: string;
  refs: ScmRef[];
  head: boolean;
  path: string | null;
};
export type ScmBlame = { hash: string; commit: string; author: string; email: string; time: number; summary: string };
/** A conflicted file's three versions (the index's stages 1, 2, 3) and the names of its two sides. */
export type MergeSides = {
  base: string | null;
  current: string | null;
  incoming: string | null;
  currentLabel: string;
  incomingLabel: string;
};

export type { LspSession };
/** One of AVA's own MCP servers (ava_mcp.rs), as a project's agents get it or not. */
export type AvaMcpServer = {
  id: 'board' | 'orchestrator' | 'ask' | 'memory' | 'design' | 'pages';
  /** Its name in the agent's MCP servers, e.g. `ava-board`. */
  name: string;
  url: string;
  about: string;
  tools: string[];
  /** The add-on that brings it; `null` for a core one. */
  addon: string | null;
  /** Whether the project's agents get it at launch. */
  given: boolean;
  /** Why not, when they do not. */
  reason: string | null;
};

export type VaultSync = { git: boolean; remote: string | null; changes: number; ahead: number; behind: number };

/** A note of the memory vault: its path from the folder listed, and when it last changed (seconds). */
export type VaultNote = { path: string; title: string; modified: number };
/** A note of the vault's graph: the project folder it lives in, and its `#tags`. */
export type GraphNode = { path: string; title: string; project: string | null; tags: string[] };
/** A link from one note to another (a `[[wikilink]]` or a Markdown link that names a note of the vault). */
export type GraphEdge = { from: string; to: string };
export type VaultGraph = { nodes: GraphNode[]; edges: GraphEdge[] };
/** A search result: the line that matched when the match is in the contents. */
export type VaultHit = { path: string; title: string; snippet: string | null };
/** A project's folder in the vault: absolute, and from the vault's root (`projects/<slug>`). */
export type ProjectMemory = { folder: string; relative: string; notes: VaultNote[] };

/** A connected integration (the catalog's id), for every project or for one; its keys' values are in ~/.ava/config.json. */
export type ProjectIntegration = {
  id: string;
  keys: string[];
};

/** Where an integration that applies to a project comes from. */
export type IntegrationSource = 'inherited' | 'override' | 'project';

/** An integration that applies to a project. */
export type ResolvedIntegration = { id: string; keys: string[]; source: IntegrationSource };

/** An integration's server in a project's `.mcp.json`. */
export type IntegrationServerState =
  | { kind: 'available' }
  | { kind: 'added' }
  /** Another entry (`name`) already runs the same server. */
  | { kind: 'foreign'; name: string }
  /** `.mcp.json` runs this service (`name`) but it is not connected in AVA. */
  | { kind: 'unconnected'; name: string };

export type IntegrationServer = { id: string; source: IntegrationSource | null; state: IntegrationServerState };

export type IntegrationServers = {
  servers: IntegrationServer[];
  /** `.mcp.json` is tracked by git: sessions get a change once it is committed. */
  tracked: boolean;
};

/** Seconds by language, by file (from the project's folder) and by branch. */
export type TimeDetail = {
  languages: Record<string, number>;
  files: Record<string, number>;
  branches: Record<string, number>;
  /** All tracked seconds of the day by local hour, `"0"` to `"23"`. */
  hours?: Record<string, number>;
};

/** Time spent on one file, as the editor saw it. */
export type TimeSpent = { file: string; language: string; branch: string | null; seconds: number };

/** A board task, or a sub-task when it has a parent (same model, at most `MAX_TASK_DEPTH` levels below the board). */
export type Task = {
  id: string;
  title: string;
  /** Markdown. */
  description: string;
  status: TaskStatus;
  /** What kind of work it is; feature when left out. */
  type?: TaskType;
  /** The first of `serviceIds`. */
  serviceId: string | null;
  /** The project services the task is about. */
  serviceIds: string[];
  parentId: string | null;
  createdAt: number;
  priority: TaskPriority | null;
  /** The pull request that delivers the task: the first of `pullRequests`. */
  pullRequest: string | null;
  /** Every pull request that delivers it, one per repository of a multi-repo session. */
  pullRequests?: string[];
  /** The issue the task comes from. */
  issue: string | null;
  /** The version that ships the task: `0.2.0`, `v1.4`… */
  version: string | null;
  /** When it is due, `YYYY-MM-DD`. */
  due: string | null;
  /** Off the board and the lists; its sub-tasks go with it. */
  archived?: boolean;
  /** Free labels: `bug`, `design`… */
  tags?: string[];
  /** The tasks that must be done first: this one requires them, they block it. */
  blockedBy?: string[];
  /** Who works on it, people and bots alike: `you`, the project's people (`Person.id`), its team members (`Member.id`). */
  assignees?: string[];
  /** The GitHub logins AVA assigned from the pull request: one removed since is not added back. */
  githubPeople?: string[];
  /** How big it is; a parent's sub-tasks add theirs on top, as points (`sizeOf`). */
  size?: TaskSize | null;
  /** Its number in the project, for its key (`STO-12`). */
  number?: number;
  /** Its values of the project's properties; its services' show beside them, read-only (`rollupOf`). */
  properties?: PropertyValues;
  /** The sprint it is planned into (`sprints.rs`); null or absent for none. */
  sprintId?: string | null;
  comments?: TaskComment[];
  /** What happened to the task, oldest first. */
  activity?: TaskActivity[];
};

/**
 * How big a task is, as a T-shirt size: XS up to 30 minutes of work, S up to 2 hours, M up to a day, L up to 3 days, XL
 * beyond (the thresholds time estimates were migrated with, `tasks::Size::of_minutes`).
 */
export type TaskSize = 'XS' | 'S' | 'M' | 'L' | 'XL';

/** Who acted: the user in AVA, or an agent through the boards MCP server. */
export type TaskActor = 'you' | 'agent' | (string & {});

export type TaskComment = { id: string; author: TaskActor; body: string; createdAt: number };

export type TaskActivity = {
  at: number;
  actor: TaskActor;
  /**
   * created, status, type, priority, title, version, due, pullRequest, issue, tags, blockedBy, assignees (ids),
   * size (XS to XL; timeEstimate in minutes and estimate in story points before), archived, restored, commented.
   */
  action: string;
  from?: string | null;
  to?: string | null;
};

/** A saved way to look at the board: its layout, filters and, for the list, what it groups by. */
export type TaskView = {
  id: string;
  name: string;
  layout: 'board' | 'list';
  filter: TaskFilter;
  groupBy: TaskGroupBy | null;
  /** What the board's cards show; the defaults when left out. */
  cardFields?: CardField[] | null;
  /** How sub-tasks show; hidden (in their parent only) when left out. */
  subTasks?: SubTaskMode | null;
};

/** Sub-tasks on the board: in their parent only, as cards of their own, or nested in their parent's card. */
export type SubTaskMode = 'hidden' | 'cards' | 'nested';

/** A field a board card can show or hide. */
export type CardField =
  | 'key'
  | 'type'
  | 'priority'
  | 'assignees'
  | 'estimate'
  | 'due'
  | 'tags'
  | 'subTasks'
  | 'services'
  | 'version'
  | 'links'
  | 'comments'
  | 'checklist'
  | 'agents'
  | 'properties';

/** `property:<id>` groups by a property's value, `via:<id>` by its services' (the rollup). */
export type TaskGroupBy =
  | 'status'
  | 'type'
  | 'priority'
  | 'version'
  | 'service'
  | 'tag'
  | 'member'
  | `property:${string}`
  | `via:${string}`;

/** Empty lists match everything; `none` matches a task without the field. */
export type TaskFilter = {
  text?: string;
  statuses?: TaskStatus[];
  types?: TaskType[];
  priorities?: (TaskPriority | 'none')[];
  services?: string[];
  versions?: string[];
  links?: ('pullRequest' | 'issue' | 'none')[];
  dues?: ('overdue' | 'week' | 'none')[];
  tags?: string[];
  /** Assignee ids (`you`, people, members). */
  members?: string[];
  /**
   * The project's properties: property id → option ids (`none` for no value), any of them; a key `via:<id>` reads the
   * property through the task's services (the rollup).
   */
  properties?: Record<string, string[]>;
  /** Sprint ids, `current` for the one under way (whichever it is then), `none` for tasks in no sprint. */
  sprints?: string[];
  /** The focus: parent task ids whose sub-tasks the board shows, in place of the board's own tasks. */
  parents?: string[];
  /** The archived tasks only, in place of the others. */
  archived?: boolean;
};

/**
 * Which boards agents may write to: an agent launched by AVA in a project writes to its board and the boards linked
 * from it (`from` → `to`); other agents, as `outside` says. Reading is open to all.
 */
export type BoardAccess = {
  links: { from: string; to: string }[];
  outside: boolean;
  /** The lead (Home's chat, the user's agent across every project) may write to every board and change the teams. */
  orchestrator?: boolean;
};

/** How an agent has one of AVA's skills: `linked` is a link to a folder of its own, left alone. */
export type AvaSkillState = 'missing' | 'current' | 'outdated' | 'linked';

export type AvaSkill = { name: string; description: string; claude: AvaSkillState; codex: AvaSkillState };
/** Someone tasks are assigned to besides the user and the team's members: by name, met on GitHub, or a bot of theirs. */
export type Person = {
  id: string;
  name: string;
  login?: string | null;
  avatarUrl?: string | null;
  /** For a bot: the person it belongs to (`Person.id`), shown "Bot (Owner)". */
  owner?: string | null;
};

/** Someone to assign who may not be in the project yet: by name, or a GitHub account. */
export type NewPerson = { name: string; login?: string | null; avatarUrl?: string | null };

/** A GitHub account seen on the project's repositories. */
export type GitHubPerson = { login: string; name: string | null; avatarUrl: string };

/** Mirrors `tasks::MAX_DEPTH` in the backend. */
export const MAX_TASK_DEPTH = 2;

/** `serviceId` defaults to the parent's. */
export type NewTask = {
  title: string;
  parentId?: string;
  status?: TaskStatus;
  serviceId?: string;
  priority?: TaskPriority;
  version?: string;
  type?: TaskType;
  description?: string;
  tags?: string[];
  assignees?: string[];
  size?: TaskSize;
  properties?: PropertyValues;
  sprintId?: string | null;
};

export type TaskFields = Pick<
  Task,
  | 'title'
  | 'description'
  | 'status'
  | 'type'
  | 'serviceId'
  | 'serviceIds'
  | 'priority'
  | 'pullRequest'
  | 'pullRequests'
  | 'issue'
  | 'version'
  | 'due'
  | 'archived'
  | 'tags'
  | 'blockedBy'
  | 'assignees'
  | 'size'
  | 'properties'
  | 'sprintId'
>;

/** A column of a project's board (`workflow.rs`). */
export type WorkflowColumn = {
  /** What its tasks store as their status. Empty for a new column: the backend makes one from its name. */
  id: string;
  name: string;
  /** A colour of the theme (`COLUMN_COLOURS`); absent or null for its usual one. */
  colour?: string | null;
  category: ColumnCategory;
  /** Kept out of the board and the pickers; its tasks stay in it. */
  hidden?: boolean;
};

export type Project = {
  id: string;
  name: string;
  /** The prefix of its task keys (`STO` in `STO-12`). */
  key?: string;
  description: string;
  createdAt: number;
  services: Service[];
  /** In board order. */
  tasks: Task[];
  /** The board's columns, in order; absent for the default eight (`columnsOf`). */
  workflow?: WorkflowColumn[];
  /** Its own properties of tasks and services; absent for none. */
  properties?: Property[];
  /** Its sprints, when it uses them (`sprints.rs`); absent for a project that never turned them on. */
  sprints?: Sprints;
  website: string | null;
  /** The linked Railway project: its tab shows the environments, services and usage. */
  railwayProjectId?: string | null;
  /** Its integrations; their keys are in ~/.ava/config.json, only their names here. */
  integrations?: ProjectIntegration[];
  /** Services of its `.mcp.json` it was told to connect in AVA, and said no. */
  dismissedIntegrations?: string[];
  /** The website's favicon as a `data:` URL: the project's logo unless one is picked. */
  icon: string | null;
  /** The logo picked for it (an emoji, a symbol in a colour, a picture); absent or null shows the favicon. */
  logo?: PickedIcon | null;
  /** The project's folder on this Mac, where its skills are installed. */
  path: string | null;
  /** The cover above its overview; null draws the default pattern. */
  banner: Banner | null;
  /** The session (git worktree) the explorer, the Code tab and the terminals work in; null is `path`. */
  workspace: string | null;
  /** Time spent on the project in AVA: day (YYYY-MM-DD) → seconds. */
  time?: Record<string, number>;
  /** Where the time went on the days the Code tab was used: day → seconds by language, file and branch. */
  timeDetail?: Record<string, TimeDetail>;
  /** Settings of this project only, over the user's (same keys as settings.json). */
  settings?: Record<string, unknown>;
  /** Saved views of the board. */
  views?: TaskView[];
  /** What changed on the project itself (name, services, settings), oldest first; the tasks keep their own. */
  history?: TaskActivity[];
  /** Its team: its private bots, and the members (global or private bots) working on it. */
  team?: Team;
  /** Set for a shared project: its board lives on this sync server, with the team's. */
  shared?: SharedLink | null;
  /** The GitHub organization or account it follows. */
  org?: OrgLink | null;
  /** The service whose repository Source control, the branch and Releases follow, in a project of several. */
  repoFocus?: string | null;
  /** Its folder holds the clones of its repositories (a project of several), rather than being one of them. */
  parentFolder?: boolean;
  /** The Cloudflare zone picked in its Cloudflare tab; absent or null matches one from its website. */
  cloudflareZoneId?: string | null;
  /** Where its pages' monitoring blocks read (`datasources.rs`): Prometheus APIs, PostgreSQL databases, Grafana
   * instances. Their tokens and passwords are kept apart, never here. */
  sources?: DataSource[];
  /** How its views are arranged in the sidebar; absent or null is the default. */
  tabLayout?: ViewLayout | null;
  /** Its multi-repo sessions: a worktree per repository, on one branch, in one folder. */
  sessionGroups?: SessionGroup[];
  /** Its sessions as stored (a multi-repo session's members carry its id); the sidebar reads them with git. */
  sessions?: { path: string; serviceId?: string | null; groupId?: string | null }[];
  /**
   * Its add-ons: views beyond the core ones (Railway, Design, Memory…), added from the views' gallery. Absent or null
   * for a project from before add-ons, which keeps the views it listed.
   */
  addons?: string[] | null;
};

/** A multi-repo session as stored: its members are worktrees on its branch, in its folder (session_groups.rs). */
export type SessionGroup = {
  id: string;
  name: string;
  path: string;
  branch: string;
  createdAt: number;
  taskId?: string | null;
  agent?: AgentKind | null;
  memberId?: string | null;
  /** The service of the member Source control and the one-repository views follow; null is the first. */
  focus?: string | null;
};

/** The views of a project or of Home as their user arranged them: every id in order, and the ones left out. */
export type ViewLayout = { order: string[]; hidden: string[] };

/** An identity independent of the agent that runs it: a Developer, a Reviewer… */
export type Bot = {
  id: string;
  /** Its folder in the memory vault (`agents/<slug>/`), set once. */
  slug: string;
  name: string;
  /** One line: "Fullstack developer". */
  role: string;
  /** Kept from older files, where an avatar could be this emoji. */
  emoji: string;
  /** An uploaded picture as a `data:image/…` URL; anything else shows the bot's AVA. */
  avatar: string;
  /** Its AVA; unset, one made from its id that stays the same (`seededAva`). */
  ava?: AvaLook | null;
  /** One of the cover colours. */
  color: string;
  /** Markdown: who it is. */
  description: string;
  /** Markdown: how it works, given to the agent that runs it. */
  instructions: string;
  skills: string[];
  /** The agents that may run it, the first by default. */
  runtimes: AgentKind[];
  model: string | null;
  createdAt: number;
};

/** A bot as it is sent: no id makes a new one. */
export type BotInput = Omit<Bot, 'id' | 'slug' | 'createdAt'> & { id?: string | null };

/** How far a member goes without asking when AVA starts it on its own. */
export type Autonomy = 'ask' | 'edits' | 'full';

/** A bot in a project's team. */
export type Member = {
  id: string;
  botId: string;
  /** The agent that runs it here; null is its bot's first. */
  runtime: AgentKind | null;
  model: string | null;
  /** Markdown: what it must know in this project. */
  instructions: string;
  autonomy: Autonomy;
  /** A disabled member keeps its memory, and AVA refuses its writes. */
  enabled: boolean;
  createdAt: number;
};

/** Where a shared project lives: its sync server and the id it gave the project. */
export type SharedLink = { server: string; id: string };

export type SharedRole = 'owner' | 'member' | 'viewer';

/** An agent's (or a person's) hold on a shared board's task. */
export type SharedClaim = {
  taskId: string;
  login: string;
  /** `claude`, `codex`… or empty for a person. */
  agent: string;
  /** The branch it works on. */
  session: string;
  at: number;
  heartbeat: number;
};

/** A shared project as the sync server last said it is; volatile, kept in memory by the backend. */
export type SharedState = {
  /** Got its first snapshot since AVA started: until then the board is connecting, not offline. */
  synced: boolean;
  online: boolean;
  /** Why it is offline, or which changes the server refused. */
  error: string | null;
  login: string | null;
  role: SharedRole | null;
  autoAccept: boolean;
  members: { login: string; role: SharedRole }[];
  /** Owners only. */
  requests: { login: string; canPush: boolean; at: number }[];
  claims: SharedClaim[];
  /** The link to send teammates. */
  link: string;
  /** Why the joined project has no folder, when git could not make one. */
  warning: string | null;
  /** The sync server to sign in to: it ended AVA's session there, or AVA has none yet. */
  signIn: string | null;
  /** The changes the server refuses, each with why. */
  refused: RefusedChange[];
  /** The server's admins collect the agents' usage in its projects (numbers only): AVA sends it hourly. */
  collectsUsage: boolean;
};

/** A task's change the sync server refused for good, or fields changed here and on the server alike (a conflict). */
export type RefusedChange = {
  taskId: string;
  title: string;
  /** The fields that were sent, or that conflict. */
  fields: string[];
  /** The server's message, or what the server has for a conflict. */
  why: string;
  /** Kept here and not sent until the user picks a side (`resolveSharedConflict`). */
  conflict: boolean;
};

export type PendingJoin = { server: string; id: string; at: number };

/** A sign-in to a sync server under way: GitHub's code to enter, where, and the server's handle to follow it. */
export type SyncDevice = {
  handle: string;
  userCode: string;
  verificationUri: string;
  interval: number;
  /** Where the code is entered: GitHub, or the server's GitLab instance. */
  provider: 'github' | 'gitlab';
};

/** What a sync server signs people in with: GitHub, and a GitLab instance (its host) when it has an application. */
export type SyncProviders = { github: boolean; gitlab: string | null };

export type JoinResult = {
  access: 'joined' | 'requested';
  project: Project | null;
  /** A local project on the same repository, whose open tasks may be copied to the shared board. */
  localCopy: { projectId: string; name: string; openTasks: number } | null;
  /** Why the project came without a folder, when git could not make one. */
  warning: string | null;
};

/** A shared project of a local project's repository, with the user's access to it. */
export type SharedMatch = {
  id: string;
  name: string;
  repo: string | null;
  access: SharedRole | 'requested' | 'none';
  link: string;
};

export type MemberFields = Pick<Member, 'id' | 'runtime' | 'model' | 'instructions' | 'autonomy' | 'enabled'>;

export type Team = { bots: Bot[]; members: Member[]; people?: Person[]; chart?: OrgChart };

/**
 * A team's org chart (org_chart.rs): where its nodes sit, its departments and who reports to whom. A node is `you`,
 * `orchestrator`, a member's id or a person's id; one without a place is laid out until it is moved.
 */
export type OrgChart = {
  nodes: { id: string; x: number; y: number }[];
  departments: Department[];
  /** `report` reports to `manager`: one manager each. */
  links: { report: string; manager: string }[];
};

/** A named, coloured frame on the chart: the nodes whose centre is inside it are in it. */
export type Department = {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type MessageKind = 'message' | 'review' | 'handoff' | 'blocker' | 'delegation' | 'result';

/** A message between members, the lead and the user, in a project. */
export type TeamMessage = {
  id: string;
  projectId: string;
  at: number;
  /** A member id, `lead` or `you`. */
  from: string;
  /** `member:<id>`, `bot:<id>`, `team`, `lead` or `you`. */
  to: string;
  kind: MessageKind;
  taskId: string | null;
  body: string;
  readBy: string[];
};

/** Something an agent did, from its hooks, its MCP calls or its terminal. */
export type AgentEvent = {
  id: number;
  at: number;
  projectId: string | null;
  memberId: string | null;
  cwd: string | null;
  runtime: AgentKind | null;
  kind: string;
  detail: string | null;
  taskId: string | null;
  to: string | null;
  /** On a usage limit (`limited`): the account id the agent ran on. */
  account?: string | null;
};

/** What an inbox item asks of the user (`inbox.rs`). */
export type InboxKind =
  | 'question'
  | 'stopped'
  | 'review'
  | 'blocker'
  | 'mention'
  | 'ciFailed'
  /** Pull requests red only because the CI could not run (billing, no runner, cancelled): one item per project. */
  | 'ciInfra'
  | 'delegation'
  | 'limitHit'
  | 'ask';

/** Who an inbox item comes from: a member (its bot's face), a plain agent, the lead or a person. */
export type InboxWho = {
  name: string;
  memberId: string | null;
  botId: string | null;
  runtime: AgentKind | null;
  /** Its manager line on the team's org chart, nearest first. */
  managers?: string[];
};

/** One option of an ask's question. */
export type AskChoice = { label: string; description?: string; recommended?: boolean };

export type AskQuestion = { id: string; header?: string; text: string; options: AskChoice[]; multiple?: boolean };

/** What an agent asks: a questionnaire, or a review of design sections (the sections are on one page). */
export type AskBody =
  | { kind: 'questionnaire'; questions: AskQuestion[] }
  | {
      kind: 'review';
      page: string;
      sections: string[];
      /** The sections' names when the ask was made, in the same order. */
      sectionNames?: string[];
      prompt?: string;
    };

export type AskStatus = 'open' | 'answered' | 'skipped' | 'cancelled';

export type AskFrame = { id: string; name: string; url: string; variant?: string };

/** What a settled ask holds: the answers, as the agent reads them. */
export type AskAnswer =
  | {
      kind: 'questionnaire';
      answers: { question: string; choices: string[]; other?: string }[];
      note?: string;
    }
  | {
      kind: 'review';
      picks: { section: { id: string; name: string }; frame: AskFrame | null }[];
      comments: {
        id: string;
        frame: { id: string; name: string };
        anchor?: unknown;
        body: string;
        capture?: string;
        /** An agent's comment the user replied to comes with its thread's replies. */
        replies?: { author: string; body: string }[];
      }[];
      note?: string;
    }
  | { kind: 'skipped'; note?: string };

/** A question an agent put to the user (`ask_user`): it waits in the inbox until answered, skipped or withdrawn. */
export type Ask = {
  id: string;
  projectId: string;
  /** The asker's copy of the project: a session's worktree or the main root. */
  folder: string;
  branch?: string;
  memberId?: string;
  agent?: AgentKind;
  /** The terminal that asked: where a late answer is typed. */
  terminal?: string;
  taskId?: string;
  at: number;
  title: string;
  context?: string;
  body: AskBody;
  status: AskStatus;
  settledAt?: number;
  answer?: AskAnswer;
  /** The blocking call gave up or the client left; absent while a call still holds the ask. */
  returnedAt?: number;
  delivered?: { by: 'call' | 'tool' | 'terminal'; at: number };
  /** Why the agent withdrew it, when it said. */
  reason?: string;
};

/** What the user sends back: a review's picks are read from the canvas, its comments are the ids included. */
export type AskReply =
  | {
      kind: 'questionnaire';
      answers: { question: string; choices: string[]; other?: string }[];
      note?: string;
    }
  | { kind: 'review'; comments: string[]; note?: string };

/** Something across the projects that waits on the user: derived from the agents' events, tasks and messages. */
export type InboxItem = {
  id: string;
  kind: InboxKind;
  projectId: string;
  /** When it arrived, in milliseconds. */
  at: number;
  taskId: string | null;
  taskKey: string | null;
  taskTitle: string | null;
  who: InboxWho | null;
  /** What it needs, in one line. */
  summary: string;
  /** Where the agent works: a session's worktree, or the project's folder. */
  folder: string | null;
  /** A pull request to review. */
  url: string | null;
  messageId: string | null;
  /** The delegation it is about (a `delegation` item). */
  delegationId?: string | null;
  /** On a usage limit: the account the agent ran on. */
  account?: string | null;
  /** On a snoozed item: when it comes back. */
  snoozedUntil: number | null;
  /** An `ask` item: what the agent asks. */
  ask?: Ask | null;
};

/** What waits now, newest first, and what is snoozed, soonest back first. */
export type Inbox = { items: InboxItem[]; snoozed: InboxItem[] };

/** A check's state, or a pull request's (`none` without checks yet; never `skipped`). */
export type CheckState = 'none' | 'pending' | 'passing' | 'failing' | 'skipped';

/** One check of a pull request: a GitHub Actions job, or a commit status (Vercel, Netlify…). */
export type CiCheck = {
  name: string;
  /** The workflow of a GitHub Actions job. */
  workflow: string | null;
  state: CheckState;
  /** GitHub's word once it ended: `failure`, `timed_out`, `success`… */
  conclusion: string | null;
  url: string | null;
  startedAt: string | null;
  completedAt: string | null;
  /** What was read of it once it failed; `infra` set when the CI could not run it (not the code's fault). */
  diagnosis?: { infra: CiInfra | null; message: string | null };
};

/** Why a check failed when it is not the code's fault (`ci.rs`). */
export type CiInfra = 'billing' | 'runner' | 'cancelled';

/** A pull request the CI loop watches (`ci.rs`): a task's, or a live session's branch's. */
export type PullCi = {
  url: string;
  projectId: string;
  taskId: string | null;
  number: number;
  title: string;
  /** Its head branch. */
  branch: string;
  headSha: string;
  pullState: 'open' | 'merged' | 'closed';
  state: CheckState;
  checks: CiCheck[];
  changedAt: number;
  /** When its checks turned red on this head. */
  failedAt: number | null;
  /** The fixes asked since its checks last passed. */
  fixes: { sha: string; at: number; auto: boolean }[];
};

/** A pull request in AVA (`pulls.rs`), or a GitLab merge request (`gitlab_mr.rs`): its header, its reviews, and what merging it does. */
export type PullView = {
  provider: 'github' | 'gitlab';
  url: string;
  owner: string;
  repo: string;
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  author: string;
  authorAvatar: string | null;
  createdAt: string | null;
  head: string;
  base: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | string;
  mergeState: string;
  inMergeQueue: boolean;
  /**
   * Its base merges through a merge queue: merging adds it to the queue. On GitLab: a merge train, or a pipeline still
   * running (merging then sets it to merge once the pipeline passes).
   */
  mergeQueue: boolean;
  /** GitLab: the queue is the project's merge train. */
  mergeTrain: boolean;
  mergeMethods: ('squash' | 'merge' | 'rebase')[];
  viewer: string;
  /** The signed-in account opened it: GitHub refuses its author's review (GitLab leaves it to the project). */
  mine: boolean;
  reviews: { author: string; state: string; submittedAt: string | null }[];
  requested: string[];
  /** It merges by itself once its checks pass (GitHub's auto-merge, GitLab's "merge when pipeline succeeds"). */
  autoMerge: boolean;
  /** The repository lets it merge by itself once its checks pass. */
  autoMergeAllowed: boolean;
  /** The repository deletes merged branches: "Delete the branch" starts ticked. */
  deleteBranchDefault: boolean;
  /** Its head branch is still there. */
  headExists: boolean;
};

/** How to merge, from the dialog's merge panel (`pulls.rs` `MergeOptions`). */
export type MergeOptions = {
  /** The merge or squash commit's first line; the provider's own when empty. */
  subject: string | null;
  body: string | null;
  deleteBranch: boolean;
  /** Merge once the checks pass instead of now. */
  auto: boolean;
};

/** One `@@ -a,b +c,d @@` of a file's diff: where GitHub takes comments. */
export type DiffHunk = { oldStart: number; oldLines: number; newStart: number; newLines: number };

/** A changed file of a pull request (`pull_review.rs`). */
export type PullFile = {
  path: string;
  previousPath: string | null;
  status: 'added' | 'modified' | 'removed' | 'renamed';
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  /** The provider gave no diff (binary, too large). */
  noDiff: boolean;
};

export type PullFiles = { baseSha: string; headSha: string; startSha: string; files: PullFile[] };

/** A file's text before and after, for the diff view. */
export type FileTexts = { before: string | null; after: string | null; binary: boolean; tooLarge: boolean };

export type PullCommit = {
  sha: string;
  title: string;
  author: string;
  avatar: string | null;
  at: string | null;
  url: string | null;
};

export type PullComment = {
  id: string;
  author: string;
  avatar: string | null;
  body: string;
  createdAt: string | null;
  mine: boolean;
  /** A review's verdict when the comment is a review's body. */
  review: string | null;
};

/** A thread on a line of a file, or (GitLab) a discussion on the merge request itself (`path` null). */
export type ReviewThread = {
  id: string;
  path: string | null;
  line: number | null;
  oldLine: number | null;
  resolved: boolean;
  resolvable: boolean;
  outdated: boolean;
  comments: PullComment[];
};

export type PullDiscussion = { threads: ReviewThread[]; comments: PullComment[] };

/** Where a new comment on a line goes. */
export type LinePlace = {
  path: string;
  oldPath: string | null;
  line: number | null;
  oldLine: number | null;
  baseSha: string;
  headSha: string;
  startSha: string;
};

export type PipelineJob = {
  id: string;
  name: string;
  stage: string | null;
  state: CheckState;
  status: string;
  url: string | null;
  startedAt: string | null;
  completedAt: string | null;
  canRetry: boolean;
  canCancel: boolean;
  canPlay: boolean;
};

/** A GitHub Actions workflow run, or a GitLab pipeline (`pull_pipelines.rs`). */
export type Pipeline = {
  id: string;
  name: string;
  state: CheckState;
  status: string;
  url: string | null;
  createdAt: string | null;
  event: string | null;
  jobs: PipelineJob[];
  canRetry: boolean;
  canCancel: boolean;
};

export type PipelineAction = 'retry' | 'cancel' | 'play';

/** What Fix it sends: the failing logs in a prompt, and the session on the branch when there is one. */
export type CiFixPlan = { url: string; sha: string; prompt: string; folder: string | null };

export type MemberState = { state: Presence; last: AgentEvent | null; running: number };

/** A member's memory folders in the vault. */
export type MemberMemory = { vault: string; bot: string | null; project: string; member: string };

export type Banner =
  | { kind: 'pattern'; pattern: string; color: string }
  | { kind: 'image'; url: string; credit: string | null; creditUrl: string | null };

/** Blocks the user's page can hold. */
export type ProfileBlockKind =
  | 'stats'
  | 'contributions'
  | 'pinned'
  | 'languages'
  | 'activeRepos'
  | 'orgs'
  | 'repo'
  | 'link'
  | 'links'
  | 'socials'
  | 'note'
  | 'heading'
  | 'image'
  | 'location'
  | 'qr'
  | 'projects'
  | 'time'
  | 'carousel'
  | 'level'
  | 'now'
  | 'ring'
  | 'quote'
  | 'map'
  | 'music'
  | 'video'
  | 'post'
  | 'booking'
  | 'stack'
  // AVA's game, on the page and on Home.
  | 'streak'
  | 'heatmap'
  | 'badges'
  | 'hours'
  | 'shipped'
  | 'codeLanguages'
  // Home only.
  | 'greeting'
  | 'today'
  | 'activity'
  | 'agents'
  | 'needs'
  | 'inflight'
  | 'usage'
  | 'companion'
  // A project's pages only: its tasks as a list, a chart or a count, and its services.
  | 'taskList'
  | 'taskChart'
  | 'taskCount'
  | 'services'
  // A project's monitoring blocks: its metrics source's series as a chart, a stat, a gauge or a table.
  | 'metricSeries'
  | 'metricStat'
  | 'metricGauge'
  | 'metricTable';

export type ProfileLink = { id: string; label: string; url: string; icon: string | null };

/** One tile of the user's page; which fields matter depends on `kind`. */
export type ProfileBlock = {
  id: string;
  kind: ProfileBlockKind;
  /** Columns and rows it spans: 1 to 4, 1 to 3. */
  w: number;
  h: number;
  hidden: boolean;
  title: string | null;
  /** A link's or an image's address, or a repository's `owner/name`. */
  url: string | null;
  /** A note's Markdown, a heading's or a caption's text. */
  text: string | null;
  /** The linked site's icon, a `data:` URL. */
  icon: string | null;
  links: ProfileLink[];
  /** A picture of the linked page, a track's cover or a video's thumbnail (`https://`). */
  image: string | null;
  /** A stack's widgets, the first shown first. */
  items: ProfileBlock[];
  /** A task block's filter (a project's page): the board's, and `doneWithin` days. */
  filter?: PageFilter | null;
  /** What a chart groups the tasks by. */
  field?: PageField | null;
  chart?: 'bar' | 'donut' | null;
  /** What a chart or a count adds up; tasks when unset. */
  measure?: 'tasks' | 'points' | null;
  /** A monitoring block's PromQL queries, each with its legend (`{{label}}`). */
  queries?: MetricQuery[];
  /** Its values' unit, as Grafana names them (`percent`, `s`, `bytes`, `reqps`…). */
  unit?: string | null;
  /** The colour a value takes from each step up; the first step has no value. */
  thresholds?: MetricThreshold[];
  /** The window back from now: `6h`, `7d`; 6h when unset. */
  range?: string | null;
  /** How often it reads again: `30s`, `5m`; never when unset. */
  refresh?: string | null;
  min?: number | null;
  max?: number | null;
  decimals?: number | null;
  /** How a stat or a gauge sums its series up; the last value when unset. */
  reduce?: MetricReduce | null;
  /** The source a monitoring block reads: a data source of the page's map, or a project's source (its first when
   * unset). */
  datasource?: string | null;
  /** How some of its series or columns show: renamed, in another unit or colour, hidden. */
  fields?: FieldOverride[];
};

/** One query of a monitoring block: PromQL, SQL, or any language a Grafana source runs. */
export type MetricQuery = {
  expr: string;
  legend?: string | null;
  /** SQL's and Grafana's format: `time_series` or `table`. */
  format?: string | null;
  /** Grafana's name for it (A, B…). */
  refId?: string | null;
  /** Its own source, when not the block's (a mixed panel). */
  datasource?: string | null;
  /** Where a Grafana target holds its text (`rawSql`, `query`), when not `expr`. */
  key?: string | null;
  /** The rest of a Grafana target, sent as it is through a Grafana source. */
  target?: Record<string, unknown> | null;
};

/** How one of a block's series or columns shows, by its name. */
export type FieldOverride = {
  name: string;
  rename?: string | null;
  unit?: string | null;
  decimals?: number | null;
  color?: MetricColor | null;
  hidden?: boolean;
};
export type MetricColor = 'green' | 'yellow' | 'orange' | 'red' | 'blue' | 'purple' | 'gray';
export type MetricThreshold = { value?: number | null; color: MetricColor };
export type MetricReduce = 'last' | 'first' | 'mean' | 'max' | 'min' | 'sum';

/** How AVA signs in to a Prometheus source. */
export type PrometheusAuth = 'none' | 'bearer' | 'basic';
/** How AVA talks TLS to PostgreSQL, as libpq's sslmode (`verify` is verify-full). */
export type SslMode = 'disable' | 'prefer' | 'require' | 'verify';

/** What a data source is, and where. */
export type DataSourceKind =
  | { type: 'prometheus'; url: string; auth: PrometheusAuth; user?: string | null }
  | {
      type: 'postgres';
      host: string;
      port: number;
      database: string;
      user: string;
      sslmode: SslMode;
      /** A query's longest run, in seconds; 15 when unset. */
      timeout?: number | null;
      /** The rows a query reads at most; 5,000 when unset. */
      maxRows?: number | null;
    }
  | { type: 'grafana'; url: string };

/** One of a project's data sources (`datasources.rs`); its secret is never here, only whether one is saved. */
export type DataSource = DataSourceKind & {
  /** Its name in pages' YAML (`archive-db`). */
  id: string;
  name: string;
  secretSaved: boolean;
};

/** A data source as the settings send it: no id for a new one. */
export type DataSourceInput = DataSourceKind & { id?: string | null; name: string };

/** One of a Grafana instance's own data sources. */
export type GrafanaDatasource = { uid: string; name: string; type: string; isDefault: boolean };

/** A data source a page's blocks name (a Grafana dashboard's), and the project's source that reads for it. */
export type PageSource = {
  uid: string;
  type?: string | null;
  name?: string | null;
  /** The project's source (its id); none yet when unset. */
  source?: string | null;
  /** Through a Grafana source: the Grafana data source its queries go to (`uid` when unset). */
  grafanaUid?: string | null;
};

export type VarOption = { text: string; value: string };

/** One of a page's variables (Grafana's dashboard variables). */
export type PageVariable = {
  name: string;
  type: 'custom' | 'constant' | 'textbox' | 'interval' | 'query';
  label?: string | null;
  /** A custom list, a constant's value, a text box's default, an interval list, or a query variable's query. */
  query?: string | null;
  /** A query variable's source: a data source of the page's map, or a project's source. */
  datasource?: string | null;
  regex?: string | null;
  multi: boolean;
  includeAll: boolean;
  allValue?: string | null;
  /** The values picked (`$__all` for All). */
  current: string[];
  options: VarOption[];
  hide: boolean;
};

/** A query to run, and where (`metrics_query`). */
export type RunQuery = MetricQuery & {
  /** The project's source; its first when unset. */
  source?: string | null;
  /** Through a Grafana source: the Grafana data source it reads. */
  grafana?: { uid: string; type?: string | null } | null;
  /** The type of data source it was written for: a source that can't run it says so. */
  dsType?: string | null;
};

/** A query's answer as rows (SQL's, or a Grafana frame): numbers (times in ms), text, booleans, nulls. */
export type MetricTable = {
  query: number;
  name?: string | null;
  columns: {
    name: string;
    kind: 'time' | 'number' | 'string' | 'bool';
    labels?: Record<string, string>;
    display?: string | null;
  }[];
  rows: (number | string | boolean | null)[][];
  truncated: boolean;
};

/** A series a block draws: its name, the query it comes from, its labels and its points (ms, value or a gap). */
export type MetricSeries = {
  name: string;
  query: number;
  labels: Record<string, string>;
  points: [number, number | null][];
};

/** A block's data: its series, the window and step it covers, and the queries that failed. */
export type MetricsAnswer = {
  series: MetricSeries[];
  /** A table block's tables, or a query's whose answer has no numbers to draw. */
  tables: MetricTable[];
  errors: string[];
  from: number;
  to: number;
  step: number;
};

/** A Grafana dashboard as a page, before it is imported: its YAML, its data sources' map and what changed on the way. */
export type GrafanaImport = {
  doc: PageDoc;
  yaml: string;
  panels: number;
  notes: string[];
  /** The page made from the same dashboard before: importing again updates it. */
  update?: { slug: string; title: string } | null;
  /** How many panels read each data source of the map (by uid). */
  uses: Record<string, number>;
};

/** A task block's filter: the board's, and the tasks done in the last so many days. */
export type PageFilter = TaskFilter & { doneWithin?: number };

/** What a page's chart groups the tasks by; `doneWeek` is the week a task was done in. */
export type PageField = 'status' | 'type' | 'priority' | 'service' | 'tag' | 'member' | 'size' | 'version' | 'doneWeek';

/**
 * One of a project's Overview pages (`pages.rs`): blocks on Home's grid, kept as `.ava/pages/<slug>.yaml` in the
 * project's folder, or in `ava.json` without one. `origin` says who arranged it last.
 */
export type ProjectPage = PageDoc & {
  slug: string;
  origin: 'user' | 'agent';
  template: string | null;
  created: number;
  /** Why its file can't be read. */
  error?: string | null;
  /** Its file, when the project has a folder. */
  file?: string | null;
};

/** A page's own content, as its YAML holds it. */
export type PageDoc = {
  title: string;
  columns: number;
  blocks: ProfileBlock[];
  /** The window its monitoring blocks show (`6h`) unless a block says its own. */
  range?: string | null;
  /** How often its monitoring blocks read again. */
  refresh?: string | null;
  /** The Grafana dashboard it was imported from. */
  grafana?: { uid: string; version?: number | null } | null;
  /** The data sources its blocks name, each mapped to one of the project's sources. */
  datasources?: PageSource[];
  /** Its variables: pickers at its top. */
  variables?: PageVariable[];
};

/** A template a new page starts from. */
export type PageTemplate = { id: string; label: string; about: string };

/** What a link shows on its card, from the site's oEmbed answer or its Open Graph tags. */
export type LinkPreview = {
  title: string | null;
  description: string | null;
  image: string | null;
  author: string | null;
  site: string | null;
};

/** A place found on OpenStreetMap. */
export type Place = { lat: number; lon: number; label: string };

/** The user's page: their words in place of GitHub's, its look, and its blocks (`null` until first arranged). */
export type Profile = {
  name: string | null;
  headline: string | null;
  bio: string | null;
  location: string | null;
  cover: Banner | null;
  accent: string | null;
  layout: 'split' | 'centered';
  columns: number;
  cards: 'outline' | 'filled' | 'plain';
  blocks: ProfileBlock[] | null;
};

export type GitHubRepoCard = {
  name: string;
  fullName: string;
  description: string | null;
  url: string;
  stars: number;
  forks: number;
  language: string | null;
  languageColor: string | null;
  private: boolean;
  pushedAt: string | null;
};

/**
 * Home's dashboard: the page's blocks on a wider grid (`null` until arranged). `origin` says who arranged it: the
 * user, or their agent (the lead) when it lays out the morning's Home.
 */
export type HomeLayout = {
  origin: 'user' | 'agent';
  columns: number;
  blocks: ProfileBlock[] | null;
};

/** What GitHub knows about the linked account. */
export type GitHubProfile = {
  /** `gitlab` for a GitLab account's page (no GitHub linked): the same blocks, GitLab's data. */
  provider: 'github' | 'gitlab';
  login: string;
  name: string | null;
  avatarUrl: string;
  url: string;
  bio: string | null;
  company: string | null;
  location: string | null;
  website: string | null;
  twitter: string | null;
  hireable: boolean;
  createdAt: string;
  status: { emoji: string | null; emojiUrl: string | null; message: string | null } | null;
  followers: number;
  following: number;
  repositories: number;
  gists: number;
  stars: number;
  socials: { provider: string; label: string | null; url: string }[];
  orgs: { login: string; name: string | null; avatarUrl: string; url: string }[];
  pinned: GitHubRepoCard[];
  topRepos: GitHubRepoCard[];
  active: { repo: GitHubRepoCard; commits: number }[];
  languages: { name: string; color: string | null; bytes: number }[];
  contributions: {
    total: number;
    commits: number;
    pullRequests: number;
    issues: number;
    reviews: number;
    private: number;
    /** Every day of the last year, oldest first; weeks start on Sunday. */
    days: { date: string; count: number }[];
  };
};

/** A file or folder of a project's folder; `path` is relative to it, with `/`. */
/** A script or task of the project (Run view): `source` is where it is defined, `dir` where it runs. */
export type Script = { source: string; name: string; command: string; dir: string; detail: string };

export type FileEntry = { name: string; path: string; dir: boolean; symlink: boolean };

export type GitStatus = {
  branch: string | null;
  /** Path to M, A, D, R, U (untracked) or C (conflict). */
  files: Record<string, string>;
  /** Ignored paths; a folder ends with `/`. */
  ignored: string[];
};

/** What GitHub (or GitLab) knows about a repository, for the overview. */
export type RepoOverview = {
  provider: RepoProvider;
  path: string;
  url: string;
  description: string | null;
  homepage: string | null;
  /** Its GitHub Pages site, when it has one. */
  pages: string | null;
  topics: string[];
  stars: number;
  forks: number;
  watchers: number;
  /** Issues and pull requests together. */
  openIssues: number;
  defaultBranch: string;
  license: string | null;
  private: boolean;
  archived: boolean;
  pushedAt: string | null;
  createdAt: string | null;
  languages: { name: string; bytes: number }[];
  /** Rendered by GitHub; links are relative to `readmePath`. */
  readmeHtml: string | null;
  readmePath: string | null;
  releases: { tag: string; name: string | null; publishedAt: string | null; url: string; prerelease: boolean }[];
  tags: string[];
  contributors: { login: string; avatar: string; url: string; contributions: number }[];
  commits: { sha: string; title: string; author: string; avatar: string | null; date: string | null; url: string }[];
  /** Commits per week over a year, oldest first; null while GitHub computes it. */
  activity: { week: number; total: number }[] | null;
};

/** A GitHub account's profile README: an organization's `.github/profile/README.md`, or a user's own repository's. */
export type ProfileReadme = {
  login: string;
  organization: boolean;
  /** The repository it is written in, `owner/name`: its links are relative to it. */
  path: string;
  url: string;
  defaultBranch: string;
  readmePath: string;
  readmeHtml: string;
};

/** A repository in a few numbers, for the overview of all of a project's repositories at once. */
export type RepoSummary = {
  provider: RepoProvider;
  path: string;
  url: string;
  private: boolean;
  archived: boolean;
  pushedAt: string | null;
  stars: number;
  forks: number;
  watchers: number;
  /** Issues alone. */
  openIssues: number;
  openPullRequests: number;
  languages: { name: string; bytes: number }[];
  latestRelease: RepoOverview['releases'][number] | null;
};

/** A release of one of a project's services, as published on GitHub. */
export type ServiceRelease = {
  serviceId: string;
  tag: string;
  name: string;
  /** Markdown. */
  body: string;
  publishedAt: string | null;
  prerelease: boolean;
  url: string;
};

/** An Openverse image. */
export type Cover = {
  id: string;
  title: string;
  thumbnail: string;
  url: string;
  creator: string | null;
  landingUrl: string | null;
  license: string;
};

export type LockedSkill = {
  name: string;
  /** Where it comes from, e.g. `vercel-labs/agent-skills`. */
  source: string;
  sourceType: string;
  skillPath: string | null;
  commit: string | null;
};

export type ProjectSkills = {
  /** `local`: the project's folder; `github`: its repository, read only; `none`: no lock file. */
  from: 'local' | 'github' | 'none';
  repo: Repo | null;
  skills: LockedSkill[];
  error: string | null;
};

export type SkillHit = {
  id: string;
  source: string;
  skillId: string;
  name: string;
  installs: number;
  /** Published by the tool's own makers, as skills.sh marks it. */
  isOfficial?: boolean;
  /** On the hot list: installs since yesterday. */
  change?: number | null;
};

/** skills.sh's leaderboards: all time, the last 24 hours, and what is rising now. */
export type SkillBoard = 'all' | 'trending' | 'hot';

export type Audit = {
  provider: string;
  slug: string;
  status: 'pass' | 'warn' | 'fail' | string;
  summary: string | null;
  /** NONE, SAFE, LOW, MEDIUM, HIGH or CRITICAL. */
  riskLevel: string | null;
  categories: string[];
  auditedAt: string | null;
};

/** What the scanners skills.sh runs said about a skill; no audits when it was never scanned. */
export type SkillAudit = { url: string; audits: Audit[] };

/** One thing AVA's check noticed about an MCP server, worst first: `danger`, `warn` or `info`. */
export type McpFinding = { level: 'danger' | 'warn' | 'info'; title: string; detail: string };

/** A server of the project's `.mcp.json`. Values of its variables and headers stay out of the page. */
export type McpServer = {
  name: string;
  transport: string;
  command: string | null;
  args: string[];
  url: string | null;
  env: string[];
  headers: string[];
  findings: McpFinding[];
  config: unknown;
};

export type ProjectMcp = {
  from: 'local' | 'github' | 'none';
  repo: Repo | null;
  servers: McpServer[];
  error: string | null;
};

export type McpInput = { name: string; description: string | null; secret: boolean; required: boolean };

/** One way to run a registry server: a package (npm, PyPI, Docker) or a remote URL, as `.mcp.json` would hold it. */
export type McpInstall = { label: string; key: string; config: unknown; inputs: McpInput[]; findings: McpFinding[] };

/** A git worktree of the project on a branch of its own, where an agent works: Orca's workspace. */
export type Session = {
  /** `null` for a worktree made outside AVA. */
  id: string | null;
  name: string;
  path: string;
  /** `null` on a detached head. */
  branch: string | null;
  base: string | null;
  createdAt: number | null;
  taskId: string | null;
  agent: AgentKind | null;
  memberId?: string | null;
  /** Uncommitted changes. */
  changes: number;
  ahead: number;
  behind: number;
  lastCommit: { subject: string; time: number } | null;
  /** From local git: merged into the default branch (or its upstream is gone), no commit for two weeks, or neither. */
  state: 'merged' | 'stale' | 'active';
  /** Its folder is gone. */
  missing: boolean;
  /** Outside `~/ava/sessions/<folder>`: made by an agent next to the repository, say. */
  misplaced?: boolean;
  /** The service whose repository it is a worktree of. */
  serviceId?: string | null;
  /** What its agent works toward (goals.rs). */
  goal?: SessionGoal | null;
  /**
   * A multi-repo session's repositories, each a worktree on its branch with its own numbers; absent for a session of
   * one repository.
   */
  members?: Session[];
  /** A multi-repo session: the service of the member Source control follows. */
  focus?: string | null;
  /** A multi-repo session: its libraries linked into the members that use them (session_links.rs). */
  links?: SessionLink[];
  /** Who started it: the user, or AVA for an agent; older sessions are the user's. */
  origin?: SessionOrigin;
  /** The newest uncommitted change on disk, in milliseconds. */
  touchedAt?: number | null;
};

/**
 * A library of a multi-repo session and a member that uses it: linked through what no commit carries (a link in
 * `node_modules`, an editable install in `.venv`), or why not.
 */
export type SessionLink = {
  /** The library's folder in the session (`libs/core`). */
  library: string;
  /** The consumer's folder in the session, with a workspace package's own folder (`web/apps/site`). */
  consumer: string;
  package: string;
  kind: 'node' | 'python';
  /** `pnpm`, `npm`, `yarn`, `bun`, `uv`, `pip`, `Yarn Plug'n'Play`… */
  manager: string;
  /** `pending`: the consumer's dependencies are not installed yet; AVA links it once they are. */
  state: 'linked' | 'pending' | 'linking' | 'notLinked';
  reason: string | null;
  /** A command that links it by hand. */
  byHand: string | null;
};

/** Who started a session (sessions.rs `SessionOrigin`). */
export type SessionOrigin = 'user' | 'member' | 'delegation' | 'run' | 'ci';

/** A session's goal: Claude Code's own `/goal` (`native`), or AVA's loop that re-prompts at each turn's end. */
export type SessionGoal = {
  text: string;
  native: boolean;
  agent: AgentKind | null;
  setAt: number;
  turns: number;
  maxTurns: number;
  status: 'active' | 'met' | 'capped' | 'paused';
  /** The agent's last words, short. */
  last: string | null;
  updatedAt: number;
};

/** A goal just set, and what to send its agent. */
export type GoalStart = { goal: SessionGoal; prompt: string };

/** A turn of a session's agent ended (`session-goal`): the goal, and the next prompt when AVA's loop goes on. */
export type GoalStep = { projectId: string; path: string; goal: SessionGoal; prompt: string | null };

/** A session's own ports and database (isolation.rs), written to `.env.ava` in its worktree. */
export type Isolation = {
  slot: number;
  ports: { name: string; port: number }[];
  database: {
    kind: 'postgres' | 'mysql' | 'sqlite';
    variable: string;
    url: string;
    name: string;
    original: string;
    source: string;
  } | null;
  file: string;
  env: [string, string][];
};

/** A stdio server of `.mcp.json`, and whether the project's sessions share one process of it (mcp_share.rs). */
export type SharedServer = {
  name: string;
  shared: boolean;
  running: boolean;
  pid: number | null;
  clients: number;
  /** It likely keeps state per client (a browser, a shell): sharing may mix sessions. */
  stateful: boolean;
};
export type McpSharing = { servers: SharedServer[]; sessions: number };

/** What moving the worktrees made elsewhere into `~/ava` did. */
export type MoveReport = {
  moved: { name: string; from: string; to: string }[];
  skipped: { name: string; path: string; reason: string }[];
};

export type ProjectSessions = {
  repository: boolean;
  hasCommits: boolean;
  /** The project folder's branch, the default base. */
  branch: string | null;
  /** Where merged sessions went: origin's HEAD, main or master. */
  defaultBranch: string | null;
  branches: string[];
  /** Where new sessions go. */
  root: string;
  sessions: Session[];
  /** Each repository sessions can start in: the project's folder, or its services' clones. */
  repos?: SessionRepo[];
};

/** A repository of the project, as New session offers it. */
export type SessionRepo = {
  serviceId: string | null;
  name: string;
  path: string;
  hasCommits: boolean;
  branch: string | null;
  branches: string[];
  /** Where its new sessions go. */
  root: string;
};

export type NewSession = {
  name: string;
  base: string | null;
  taskId: string | null;
  agent: AgentKind | null;
  /** The team member who works in it. */
  memberId?: string | null;
  /** The service whose repository it starts in; by default the task's, else the first. */
  serviceId?: string | null;
  /** Several repositories: a multi-repo session over them. */
  serviceIds?: string[];
  /** The branch each repository of a multi-repo session starts from, by service; its default branch when left out. */
  bases?: Record<string, string>;
};

/** A file of the project's folder, for the Code tab: `text` is null for a binary or too large one. */
/** How a file is stored, kept when AVA saves it. A file neither UTF-8 nor UTF-16 reads as ISO-8859-1, losslessly. */
export type Encoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'latin-1';
export type Eol = 'lf' | 'crlf';

export const ENCODINGS: { id: Encoding; label: string }[] = [
  { id: 'utf-8', label: 'UTF-8' },
  { id: 'utf-8-bom', label: 'UTF-8 with BOM' },
  { id: 'utf-16le', label: 'UTF-16 LE' },
  { id: 'utf-16be', label: 'UTF-16 BE' },
  { id: 'latin-1', label: 'ISO-8859-1' },
];

export type FileContent = {
  /** With `\n` line endings, whatever the file has. */
  text: string | null;
  size: number;
  binary: boolean;
  tooLarge: boolean;
  encoding: Encoding | null;
  eol: Eol | null;
  /** Says whether the file moved since (`rereadFile`). */
  stamp: string;
};

/** A snippet of the user's or the project's (`snippets.rs`), in VS Code's syntax. */
export type Snippet = {
  name: string;
  prefixes: string[];
  body: string;
  description: string | null;
  /** VS Code's language ids; empty for every language. */
  languages: string[];
};

export type SearchOptions = {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  /** Globs such as `src/` or `*.ts`; empty for every file. */
  include: string[];
  /** Globs of files left out. */
  exclude?: string[];
  /** Only these files (the open editors). */
  only?: string[] | null;
};
/** `line` and `column` count from 1. */
export type SearchHit = { path: string; line: number; column: number; text: string };
export type SearchResult = { hits: SearchHit[]; truncated: boolean };

/** `settings.json`, the user's settings as a file they can edit. */
export type SettingsFile = {
  path: string;
  values: Record<string, unknown>;
  /** Why the file did not parse; the values are then empty. */
  error: string | null;
  modified: number;
};

/** A server of the official MCP Registry. */
export type McpHit = {
  id: string;
  title: string;
  description: string;
  version: string;
  repository: string | null;
  website: string | null;
  options: McpInstall[];
};

/** A command the chat's composer offers after `/` (chat.rs). */
export type SlashCommand = {
  name: string;
  description: string;
  /** What it takes after its name (`<file>`, `[low|high]`). */
  hint: string;
  /** Where it comes from: `built-in`, `user`, `project`, a plugin, `skill`, `prompt`; empty when the agent does not say. */
  source: string;
  /** What the composer gets instead of `/name ` (a Codex prompt's text, a Codex skill's `$name`). */
  insert?: string | null;
};

/**
 * What happens in a chat with an agent (chat.rs). `tool` events of one call share an id; later ones leave name and
 * summary empty. `at` is when it happened (ms), from the transcript or stamped as it arrives.
 */
/** A conversation of Home's chat with the lead: the user's agent across every project. */
export type HomeChat = {
  /** The chat's id (its transcript in AVA). */
  id: string;
  agent: AgentKind;
  /** An account id of the agent; the active one when null. */
  account: string | null;
  /** The folder the agent works in; the home folder when null. */
  folder: string | null;
  /** The agent's own conversation id, to resume it. */
  conversation: string | null;
  title: string;
  createdAt: number;
  updatedAt: number;
};

export type ChatEvent = { at?: number } & (
  | { type: 'ready'; conversation: string; model?: string | null }
  | { type: 'user'; text: string; attachments?: string[] }
  | { type: 'delta'; text: string }
  | { type: 'message'; text: string }
  | { type: 'thinking'; text: string }
  | {
      type: 'tool';
      id: string;
      name: string;
      summary: string;
      status: 'running' | 'done' | 'failed';
      output?: string | null;
      input?: string | null;
    }
  | { type: 'permission'; request: string; tool: string; summary: string }
  | { type: 'answered'; request: string; allowed: boolean }
  | { type: 'turnEnd'; error?: string | null; cost?: number | null }
  | { type: 'notice'; text: string }
  | { type: 'exit'; code?: number | null; error?: string | null }
  | { type: 'commands'; commands: SlashCommand[] }
  | {
      type: 'models';
      models: ChatModel[];
      mode?: string | null;
      effort?: string | null;
      modes?: ChatMode[];
      /** The model the session runs, when the agent says it here (an ACP agent after a change). */
      model?: string | null;
    }
  /** The model, effort and mode the conversation last ran with (kept in its transcript, to open it again on them). */
  | { type: 'settings'; model?: string | null; effort?: string | null; mode?: string | null }
  | { type: 'usage'; used?: number | null; window?: number | null }
);

/** A mode an ACP agent offers (OpenCode's `build` and `plan`, Cursor's `agent`, `plan` and `ask`; chat/acp.rs). */
export type ChatMode = { id: string; label: string; detail: string };

/** A model the chat's composer offers (chat.rs): `value` is what the agent takes (`opus`, `gpt-5-codex`). */
export type ChatModel = {
  value: string;
  name: string;
  description: string;
  /** The reasoning efforts it takes (`low` … `max`); empty when it takes none. */
  efforts: string[];
  defaultEffort?: string | null;
  /** The full model id an alias stands for, to know which one the chat runs. */
  resolved?: string | null;
};

/** A process a chat's agent runs: the agent itself (depth 0) and what it started. */
export type ChatProcess = {
  pid: number;
  command: string;
  /** Percent of one core. */
  cpu: number;
  /** Resident memory in bytes. */
  memory: number;
  /** Seconds since it started. */
  elapsed: number;
  depth: number;
};

/** The agents whose usage limits (their quota) AVA reads; OpenCode's and Kilo's usage and costs show, not limits. */
export const tracksUsage = (kind: AgentKind) => kind === 'claude' || kind === 'codex';

/** Cursor's, Kilo's and OpenCode's CLIs have no setting for another login folder: one account only. */
export const hasAccounts = (kind: AgentKind) => kind !== 'cursor' && kind !== 'kilo' && kind !== 'opencode';

export type QuotaWindow = {
  label: string;
  /** 0 to 100. */
  usedPercent: number;
  /** Milliseconds since the Unix epoch. */
  resetsAt: number | null;
};

/** The agent's last reported usage limits. */
export type Quota = { windows: QuotaWindow[]; updatedAt: number };

/** A published version of AVA Code: its patch notes. */
/** The projects rail as arranged: projects, and folders of projects, in order. */
export type RailEntry =
  | { kind: 'project'; id: string }
  | { kind: 'folder'; id: string; name: string; open: boolean; projects: string[] };

/** A ground for the app icon, generated by Codex; `url` is a `data:` URL. */
export type IconBackground = { id: string; prompt: string; url: string };

/** A branch built for the develop channel by the Branch build workflow. */
export type BranchBuild = { branch: string; version: string | null; publishedAt: string | null; url: string };

export type AppRelease = {
  tag: string;
  name: string;
  /** Markdown. */
  body: string;
  publishedAt: string | null;
  prerelease: boolean;
  url: string;
};

export type SpeechModel = { id: string; sizeMb: number; detail: string; downloaded: boolean };
export type SpeechStatus = { program: string | null; models: SpeechModel[] };

export type AgentAccount = {
  id: string;
  kind: AgentKind;
  label: string;
  /** The folder the CLI keeps this account's login in. */
  home: string;
  /** The user's own login (`~/.claude`, `~/.codex`), not an account added in Ava. */
  isDefault: boolean;
  /** The account the agent launches with. */
  active: boolean;
  signedIn: boolean;
  email: string | null;
  plan: string | null;
  organization: string | null;
  quota: Quota | null;
  /** Why there are no figures, when the provider says (Cursor). */
  quotaNote?: string | null;
};

export type Agent = {
  kind: AgentKind;
  name: string;
  /** Null when the CLI is not installed. */
  path: string | null;
  version: string | null;
  accounts: AgentAccount[];
  /** Kilo Gateway personal credit balance in USD, when available. */
  balance?: number | null;
};

export type AgentsOverview = {
  agents: Agent[];
  /** Whether Ava reads Claude Code's usage limits through its status line. */
  claudeQuotaTracking: { enabled: boolean; wrapsPrevious: boolean };
};

/** Requests and tokens, with their estimated API cost in USD. */
export type UsageGroup = {
  key: string;
  kind: AgentKind | null;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
};

export type UsageReport = {
  /** One per day of the range, oldest first. */
  days: { date: string; claude: number; codex: number; opencode?: number; kilo?: number }[];
  totals: UsageGroup;
  sessions: number;
  byModel: UsageGroup[];
  /** By working folder. */
  byFolder: UsageGroup[];
  /** By account id. */
  byAccount: UsageGroup[];
  unpricedModels: string[];
};

export type KeepAwakeMode = 'off' | 'on' | 'agent';
export type KeepAwakeStatus = { mode: KeepAwakeMode; active: boolean };

/** Privacy permissions AVA needs on macOS. Status is read without prompting. */
export type MacosPermissionId = 'accessibility' | 'screenRecording' | 'microphone' | 'fullDiskAccess' | 'automation';
export type MacosPermissionStatus = 'granted' | 'notGranted' | 'unknown';
export type MacosPermission = { id: MacosPermissionId; status: MacosPermissionStatus };
/** Windows: the WSL distro AVA runs its tools in, and whether agents there reach AVA on 127.0.0.1. */
export type WslStatus = { active: boolean; distro: string | null; home: string | null; mirrored: boolean };
/** Windows: the distros installed in WSL, and WSL's default one. */
export type WslDistros = { names: string[]; default: string | null };
export type CliUpdate = { kind: AgentKind; name: string; current: string; latest: string };
/** `cpu` in percent of one core, `memory` in bytes. */
export type Load = { cpu: number; memory: number };
export type AgentProcess = {
  pid: number;
  kind: AgentKind;
  cwd: string | null;
  /** The repository the agent works in. */
  folder: string | null;
  load: Load;
  processes: number;
  /** Seconds. */
  elapsed: number;
  /** The MCP servers it started (counted in `load` too). */
  mcp?: McpProcess[];
};
export type McpProcess = { pid: number; name: string; load: Load; processes: number };
/** An MCP server AVA runs once for a project's sessions. */
export type SharedMcpProcess = { projectId: string; name: string; pid: number; clients: number; load: Load };
export type Resources = {
  app: Load;
  agents: AgentProcess[];
  /** The Mac's physical memory in bytes, 0 when unknown. */
  totalMemory: number;
  sharedMcp?: SharedMcpProcess[];
};
/** The resource watchdog's state (watchdog.rs): ok, busy, critical. */
export type WatchdogLevel = 'ok' | 'busy' | 'critical';
/** One reading of the machine: `cpu` over all cores (0 to 100, smoothed), bytes elsewhere. */
export type WatchdogSample = {
  cpu: number;
  cores: number;
  memoryUsed: number;
  memoryTotal: number;
  swapUsed: number;
  pressure: 'normal' | 'warning' | 'critical';
  agents: number;
  agentsMemory: number;
  /** Percent of one core, summed. */
  agentsCpu: number;
};
/** An agent start waiting for resources. `since` in milliseconds since 1970. */
export type WatchdogWaiting = { ticket: number; label: string; projectId: string; since: number };
export type WatchdogStatus = {
  enabled: boolean;
  level: WatchdogLevel;
  /** What the readings say when busy or critical: "Memory 94 % used, swap 6.1 GB". */
  reason: string | null;
  sample: WatchdogSample;
  /** Why a start would wait now, if it would. */
  hold: string | null;
  queue: WatchdogWaiting[];
  /** Tickets free to start. */
  admitted: number[];
  /** 0 for no limit. */
  maxAgents: number;
  memoryThreshold: number;
  cpuThreshold: number;
};
export type WatchdogAdmission = { ticket: number; queued: boolean };

/**
 * A headless run (runs.rs): queued for resources or a retry, running, then how it ended; `skipped` when its
 * automation's precheck found nothing to do (no agent ran).
 */
export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'timedOut' | 'cancelled' | 'skipped';
/** What a run may do without asking: read only, edit files in its folder, or run commands too. */
export type RunAccess = 'readOnly' | 'edit' | 'full';
/** Where a run works: the project's folder, a new session (worktree), the memory vault, the home folder. */
export type RunPlace = 'project' | 'session' | 'vault' | 'home';

/** What a run does: an automation's action (its prompt a template with `{{placeholders}}`) or a run by hand. */
export type RunSpec = {
  agent: AgentKind;
  /** An account id of the agent; the project's or the active one when null. */
  account: string | null;
  model: string | null;
  effort: string | null;
  place: RunPlace;
  access: RunAccess;
  /** Markdown. */
  prompt: string;
  timeoutMinutes: number | null;
  /** Tries after the first when it fails or times out (3 at most). */
  retries: number;
  /** Claude Code only. */
  maxTurns: number | null;
  /** Claude Code only. */
  maxBudgetUsd: number | null;
  /** On a usage limit, go on at once with another account or agent instead of failing. */
  fallback?: boolean;
  /** On a usage limit nothing takes over from, start again in the same folder when it resets. */
  resumeOnReset?: boolean;
};

export type Run = {
  id: string;
  /** Null: a run of Home. */
  projectId: string | null;
  automationId: string | null;
  taskId: string | null;
  title: string;
  agent: AgentKind;
  /** The account it runs on, when one was chosen or it fell back on one. */
  account?: string | null;
  model: string | null;
  place: RunPlace;
  cwd: string | null;
  branch: string | null;
  status: RunStatus;
  attempt: number;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  prompt: string;
  result: string | null;
  error: string | null;
  costUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  turns: number | null;
  conversation: string | null;
  /** The team member it runs as (a delegation to a member). */
  memberId?: string | null;
  /** The delegation it works for: its child's run, or the review of its work (`review`). */
  delegationId?: string | null;
  review?: boolean;
  /** A side question (`/btw`) on the session at this path. */
  aside?: string | null;
  /** A skipped run: the skips in a row it stands for (its `result` says why the last one skipped). */
  skips?: number;
};

/** A delegation's brief: what its child may change, must leave alone, must pass, and who hears how it went. */
export type Brief = {
  /** Paths and globs the child may change. */
  owns: string[];
  mustNotTouch: string[];
  /** A shell command, run in the child's worktree, that must exit 0. */
  doneMeans: string;
  /** `lead`, `orchestrator`, `you`, `member:<id>`, or `task`. */
  returnsTo: string;
};

export type DelegationStatus =
  | 'queued'
  | 'running'
  | 'verifying'
  | 'reviewing'
  | 'passed'
  | 'failed'
  | 'needsYou'
  | 'cancelled';

/** What AVA found when the child ended: the files it changed against the brief, and DONE MEANS. */
export type DelegationCheck = {
  changed: string[];
  outside: string[];
  forbidden: string[];
  /** DONE MEANS's exit code; null when it did not finish. */
  code: number | null;
  /** Its last lines. */
  tail: string;
  seconds: number;
  passed: boolean;
  at: number;
};

export type DelegationReview = {
  agent: AgentKind;
  runId: string;
  /** Null while it runs. */
  verdict: 'approve' | 'changes' | 'unclear' | null;
  summary: string;
  round: number;
  at: number;
};

/**
 * Work an agent (the lead) handed to a child agent in a worktree of its own, with a brief AVA checks (delegations.rs):
 * the `delegate_task` tool of the boards' MCP server.
 */
export type Delegation = {
  id: string;
  projectId: string;
  title: string;
  prompt: string;
  brief: Brief;
  /** Who delegated: `lead`, `orchestrator`, a member's id, or `agent`. */
  lead: string;
  leadName: string;
  leadAgent: AgentKind | null;
  /** The branch the lead works on: its children nest under its session. */
  leadBranch: string | null;
  parentId: string | null;
  taskId: string | null;
  /** As asked: `codex:gpt-5.5`, a member's name. */
  target: string;
  agent: AgentKind;
  model: string | null;
  memberId: string | null;
  mode: 'headless' | 'interactive';
  access: RunAccess;
  base: string | null;
  baseCommit: string | null;
  branch: string | null;
  path: string | null;
  runIds: string[];
  status: DelegationStatus;
  /** Why it failed or waits for you, or a note on how it passed. */
  reason: string | null;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  pausedAt: number | null;
  check: DelegationCheck | null;
  reviews: DelegationReview[];
  handoffs: number;
  rounds: number;
  /** Other live delegations whose OWNS meets this one's. */
  overlaps: { delegationId: string; title: string; pairs: string[] }[];
  /** The child's last word. */
  result: string | null;
  timeoutMinutes: number | null;
};

export type DelegationStats = {
  total: number;
  live: number;
  passed: number;
  failed: number;
  needsYou: number;
  /** Passed out of passed and failed. */
  doneRate: number | null;
  medianSeconds: number | null;
};

export type Delegations = { delegations: Delegation[]; stats: DelegationStats };

/** The event the backend sends a delegation on, after each change. */
export const DELEGATIONS_CHANGED = 'delegations-changed';

/** An account to go on with after a usage limit (`limits.rs`), best first. */
export type LimitFallback = {
  agent: AgentKind;
  accountId: string;
  /** "Claude Code · jules@halden.io", "Codex". */
  label: string;
  /** Its quota's fullest window, when known. */
  usedPercent: number | null;
  /** The model it goes on with (OpenCode's or Kilo's default model in AVA), when one is set. */
  model?: string | null;
};

/** An agent stopped by a usage limit that AVA can resume when it resets (`limit_resume.rs`). */
export type LimitStop = {
  id: string;
  projectId: string | null;
  folder: string;
  agent: AgentKind;
  account: string | null;
  message: string;
  at: number;
  /** When the limit resets, when known. */
  resetsAt: number | null;
  /** It resumes then. */
  waiting: boolean;
};

/** A conversation due after its limit reset, whose terminal or chat is gone: the page opens it with `prompt`. */
export type LimitReopen = {
  projectId: string;
  folder: string;
  agent: AgentKind;
  account: string | null;
  member: string | null;
  conversation: string | null;
  started: string | null;
  /** It was a chat: its transcript. */
  chat: string | null;
  prompt: string;
};

/** A memory Claude Code kept for one of a project's folders (`memory_import.rs`). */
export type ClaudeMemory = {
  path: string;
  name: string;
  description: string | null;
  /** Claude Code's `type`: user, feedback, project, reference. */
  kind: string | null;
  /** About the user: a personal preference, which stays in Claude Code unless picked. */
  personal: boolean;
  /** The working folder it was kept for. */
  folder: string;
};

export type ProjectMemories = {
  projectId: string;
  projectName: string;
  /** Where the notes go, from the vault's root. */
  target: string;
  files: ClaudeMemory[];
};

export type MemoryImportResult = { notes: string[]; skipped: number; removed: number };

/** One entry of a run's transcript: what the agent wrote (Markdown), a tool it called, an error, a new try. */
export type RunEntry = { kind: 'text' | 'tool' | 'error' | 'attempt'; title?: string; text: string };

/** When an automation starts: a schedule (local time) or something on the project's board. */
export type AutomationTrigger =
  | { kind: 'daily'; at: string }
  /** Days 0 (Monday) to 6 (Sunday). */
  | { kind: 'weekly'; at: string; days: number[] }
  | { kind: 'every'; hours: number }
  | { kind: 'taskEnters'; status: TaskStatus }
  | { kind: 'pullRequest' }
  | { kind: 'taskCreated'; tag: string | null }
  /** The checks of a task's or a session's pull request fail; the run works on its branch. */
  | { kind: 'ciFailed' }
  | { kind: 'manual' }
  /** The forge (forge.rs): a task's pull request or merge request merged, or closed without a merge. */
  | { kind: 'pullMerged' }
  | { kind: 'pullClosed' }
  /** The first tag made on its repository after the merge, holding it. */
  | { kind: 'tagged' }
  /** The first release published after the merge, whose tag holds it. */
  | { kind: 'released' }
  /** The merge commit's pipeline ended. */
  | { kind: 'pipeline'; outcome: ForgeOutcome }
  /** A deployment to `environment` that holds the merge ended (each failure until the first success). */
  | { kind: 'deployed'; environment: string; outcome: ForgeOutcome };

/** How a pipeline or a deployment ended. */
export type ForgeOutcome = 'succeeded' | 'failed';

/** A change an automation makes on the board, to its trigger's task, before its run when it has one. */
export type BoardAction =
  | { kind: 'move'; status: TaskStatus }
  | { kind: 'addTag'; tag: string }
  | { kind: 'removeTag'; tag: string }
  /** `you`, a team member's or a person's id. */
  | { kind: 'assign'; assignee: string }
  /** Markdown, with the prompt's `{{placeholders}}`. */
  | { kind: 'comment'; body: string };

/**
 * What decides, before an agent starts, whether an automation has anything to do (prechecks.rs). Since the last run
 * that went through; a run by hand is never prechecked.
 */
export type Precheck =
  | { kind: 'none' }
  | { kind: 'newIssues' }
  | { kind: 'outdatedDeps' }
  | { kind: 'ciFailures' }
  | { kind: 'newCommits' }
  /** New commits or board changes. */
  | { kind: 'activity' }
  /** Exit 0: work; 1: nothing to do (its last line says why). */
  | { kind: 'command'; command: string };

/** An automation to start from (automation_templates.rs): the dialog's fields, filled. */
export type AutomationTemplate = {
  id: string;
  name: string;
  summary: string;
  trigger: AutomationTrigger;
  precheck: Precheck;
  place: RunPlace;
  access: RunAccess;
  effort: string | null;
  timeoutMinutes: number | null;
  retries: number;
  /** Markdown, with `{{placeholders}}`. */
  prompt: string;
};

export type AutomationRecord = {
  id: string;
  name: string;
  /** Null: one of Home's. */
  projectId: string | null;
  enabled: boolean;
  trigger: AutomationTrigger;
  action: RunSpec;
  createdAt: number;
  lastFired: number | null;
  /** `consolidation` for the memory's nightly consolidation. */
  builtin: string | null;
  precheck: Precheck;
  /** What it changes on the board first, in order (none when left out). */
  boardActions?: BoardAction[];
  /** Whether it starts its run (`action`): a workflow rule only changes the board. True when left out. */
  runAgent?: boolean;
};

/** An automation as listed: when it runs next (null when off or not scheduled) and its last run. */
export type Automation = AutomationRecord & { nextRun: number | null; lastRun: Run | null };

export type AutomationInput = Pick<
  AutomationRecord,
  'name' | 'projectId' | 'enabled' | 'trigger' | 'action' | 'precheck' | 'boardActions' | 'runAgent'
> & {
  /** Null makes one. */
  id: string | null;
};
export type Port = {
  port: number;
  pid: number;
  name: string;
  address: string;
  cwd: string | null;
  folder: string | null;
  /** System services and apps, not started from one of the user's folders. */
  external: boolean;
};

/** An element picked in a page of the built-in browser, and what should change about it (`lib/annotator.js`). */
export type Annotation = {
  id: string;
  url: string;
  title: string;
  note: string;
  selector: string;
  tag: string;
  elementId: string | null;
  classes: string[];
  text: string | null;
  /** role, aria-label, href, data-testid…, when the element has them. */
  attributes: Record<string, string>;
  /** In page pixels. */
  rect: { x: number; y: number; width: number; height: number };
  /** The component that renders it and where it is written (`src/Card.tsx:42`), when the page says so. */
  component: string | null;
  source: string | null;
};

/** What a session's agent launched to work beside it (subagents.rs), read from its transcript. */
export type SubagentStatus = 'running' | 'done' | 'failed' | 'stopped';
export type SubagentStep = {
  kind: 'prompt' | 'text' | 'tool';
  text: string;
  /** The tool's name, for a tool call. */
  tool: string | null;
  at: string | null;
};
export type Subagent = {
  /** Claude Code's agent id (or its launch's id), Codex's thread id. */
  id: string;
  description: string;
  agentType: string | null;
  model: string | null;
  status: SubagentStatus;
  /** Launched in the background, its agent going on meanwhile. */
  background: boolean;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
  tokens: number | null;
  toolUses: number | null;
  /** Its last messages and tool calls, oldest first. */
  last: SubagentStep[];
};
export type SessionSubagents = {
  /** The agent whose newest conversation in the folder this is; null when there is none. */
  agent: AgentKind | null;
  conversation: string | null;
  subagents: Subagent[];
};
export type SubagentCount = { folder: string; total: number; running: number };

export type Backend = CloudflareBackend & {
  listProjects: () => Promise<Project[]>;
  projectRail: () => Promise<RailEntry[]>;
  /** Saves the rail; the projects take its order. */
  setProjectRail: (rail: RailEntry[]) => Promise<RailEntry[]>;
  /** `several`: a plain parent folder for the clones of several repositories, without `git init`. */
  createProject: (name: string, description: string, several?: boolean) => Promise<Project>;
  updateProject: (id: string, name: string, description: string) => Promise<Project>;
  deleteProject: (id: string) => Promise<null>;
  /** Links a website (null unlinks it) and fetches its favicon as the project's logo. */
  setProjectWebsite: (projectId: string, url: string | null) => Promise<Project>;
  /** Slow: downloads the website's favicon. */
  fetchProjectIcon: (projectId: string) => Promise<Project>;
  /** The system's folder picker; the project is unchanged when it is cancelled. */
  pickProjectPath: (projectId: string) => Promise<Project>;
  /** Makes a project of a folder picked on this Mac; `null` when cancelled. An existing project of that folder comes back. */
  openProjectFolder: () => Promise<Project | null>;
  /** Links the project to its folder's repository and adds its services, when not done yet. */
  syncProjectRepo: (projectId: string) => Promise<Project>;
  setProjectBanner: (projectId: string, banner: Banner | null) => Promise<Project>;
  /** `null` goes back to the website's favicon, or the first letter. */
  setProjectLogo: (projectId: string, logo: PickedIcon | null) => Promise<Project>;
  setProjectTabs: (projectId: string, layout: ViewLayout | null) => Promise<Project>;
  /** Its add-ons, the whole list; removing one keeps its data. */
  setProjectAddons: (projectId: string, addons: string[]) => Promise<Project>;
  searchCovers: (query: string) => Promise<Cover[]>;
  repoOverview: (path: string) => Promise<RepoOverview>;
  /** The profile README of a GitHub organization or user; null when it has none. */
  profileReadme: (login: string) => Promise<ProfileReadme | null>;
  /** A few numbers of each repository, in one query. */
  reposSummary: (paths: string[]) => Promise<RepoSummary[]>;
  listDir: (projectId: string, path: string) => Promise<FileEntry[]>;
  /** null when the folder is not a git repository. */
  gitStatus: (projectId: string) => Promise<GitStatus | null>;
  /** The commit skill's rules (owner/repo/skill on GitHub), else the copy AVA ships with. */
  commitSkill: (source: string) => Promise<string>;
  generateCommitMessage: (
    projectId: string,
    agent: AgentKind,
    model: string | null,
    instructions: string,
    skill: string,
  ) => Promise<string>;
  /** Commits the staged changes, or all of them when none is staged; the new commit's short hash. */
  /** Adds active time spent on a project, on a day (YYYY-MM-DD). */
  trackTime: (
    projectId: string,
    day: string,
    seconds: number,
    detail?: TimeSpent[],
    hours?: Record<string, number>,
  ) => Promise<void>;
  companionState: () => Promise<Companion>;
  /** Gives the companion an AVA of its own; null follows the app icon again. */
  setCompanionAva: (ava: AvaLook | null) => Promise<Companion>;
  /** Adds time spent with the companion on a day (YYYY-MM-DD). */
  trackCompanionTime: (day: string, seconds: number) => Promise<void>;
  /** Shows the companion on the desktop, `size` points high, where it was left; or hides it. */
  companionWindow: (show: boolean) => Promise<void>;
  /** Where the desktop companion is in its window, in points, and whether it is held: clicks go through elsewhere. */
  companionHit: (x: number, y: number, width: number, height: number, held: boolean) => Promise<void>;
  /** One of the project's own settings; `null` goes back to the user's. */
  setProjectSetting: (projectId: string, key: string, value: unknown) => Promise<void>;
  /** whisper.cpp and the speech models on this Mac. */
  /** AVA Code's releases on GitHub, newest first. */
  appReleases: () => Promise<AppRelease[]>;
  appBranchBuilds: () => Promise<BranchBuild[]>;
  /** The names of the releases and tags of the project's GitHub services, newest first. */
  projectVersions: (projectId: string) => Promise<string[]>;
  /** The published releases of the project's GitHub services, newest first, with their notes. */
  projectReleases: (projectId: string) => Promise<ServiceRelease[]>;
  sttStatus: () => Promise<SpeechStatus>;
  /** Installs whisper.cpp with Homebrew, in Terminal. */
  sttInstall: () => Promise<void>;
  /** Installs whisper.cpp with Homebrew here, without Terminal; `onLine` gets what Homebrew writes, line by line. */
  sttSetupWhisper: (onLine: (line: string) => void) => Promise<void>;
  /** Downloads a speech model; `onProgress` gets [bytes done, bytes in all]. */
  sttDownload: (model: string, onProgress: (done: number, total: number) => void) => Promise<void>;
  /** The text said in a WAV recording (base64). */
  sttTranscribe: (model: string, language: string, audio: string) => Promise<string>;
  /** `git fetch --all`, without asking for credentials. */
  gitFetch: (projectId: string) => Promise<void>;
  /** Autocomplete from a local Ollama model: what goes between `before` and `after`. */
  codeComplete: (model: string, before: string, after: string) => Promise<string>;
  vaultSyncStatus: (vault: string) => Promise<VaultSync>;
  /** Commits the notes, pulls, pushes. */
  vaultSync: (vault: string) => Promise<VaultSync>;
  /** Makes the vault a private repository: on GitHub through gh, or on the GitLab host given through glab. */
  vaultPublish: (vault: string, name: string, gitlabHost?: string | null) => Promise<VaultSync>;
  /** The task boards' MCP server, for any agent. */
  boardMcpUrl: () => Promise<string>;
  /** The header any MCP client sends with every request: AVA's local token. */
  boardMcpHeader: () => Promise<string>;
  /** Adds the boards' MCP server to Claude Code or Codex, for every project. */
  boardMcpInstall: (agent: AgentKind) => Promise<void>;
  /** Whether the agent has the boards among its MCP servers; `outdated`: added before it said its project. */
  boardMcpStatus: (agent: AgentKind) => Promise<'missing' | 'added' | 'outdated'>;
  /**
   * AVA's MCP servers by concern and which ones the agents AVA launches in a project get (its add-ons decide); `null`:
   * the lead's, in Home's chat.
   */
  avaMcpServers: (projectId: string | null) => Promise<AvaMcpServer[]>;
  /** Which boards agents may write to. */
  sharedState: (projectId: string) => Promise<SharedState | null>;
  sharingServer: () => Promise<string>;
  /** Starts signing in to a sync server, through GitHub's device flow: the server never sees the GitHub token. */
  syncSignIn: (server: string, provider?: 'github' | 'gitlab') => Promise<SyncDevice>;
  /** What the server signs people in with (an older one: GitHub only). */
  syncSignInProviders: (server: string) => Promise<SyncProviders>;
  /** One poll of the sign-in: the GitHub login once approved (the session is kept), null while GitHub waits. */
  syncSignInPoll: (server: string, handle: string) => Promise<string | null>;
  /** The GitHub account AVA is signed in to the sync server as, if any. */
  syncSession: (server: string) => Promise<string | null>;
  syncSignOut: (server: string) => Promise<void>;
  /** Puts the project on a sync server: `server`, or the user's when left out. */
  shareProject: (projectId: string, server?: string) => Promise<Project>;
  joinShared: (link: string) => Promise<JoinResult>;
  copyOpenTasks: (from: string, to: string) => Promise<Project>;
  pendingJoins: () => Promise<PendingJoin[]>;
  cancelJoin: (server: string, id: string) => Promise<void>;
  sharedForRepo: (projectId: string) => Promise<SharedMatch[]>;
  /** Approves a request or changes a role (owners); `null` removes the member. */
  setSharedMember: (projectId: string, login: string, role: SharedRole | null) => Promise<void>;
  declineSharedRequest: (projectId: string, login: string) => Promise<void>;
  setSharedAutoAccept: (projectId: string, on: boolean) => Promise<void>;
  forceRelease: (projectId: string, taskId: string) => Promise<void>;
  leaveShared: (projectId: string) => Promise<void>;
  /** Settles a conflict (or all with no task): the local values go to the server, or the server's replace them. */
  resolveSharedConflict: (projectId: string, taskId: string | null, keepMine: boolean) => Promise<void>;
  boardAccess: () => Promise<BoardAccess>;
  setBoardAccess: (access: BoardAccess) => Promise<BoardAccess>;
  /** AVA's own skills (`/draft`, the board, the memory), and whether Claude Code and Codex have them. */
  avaSkills: () => Promise<AvaSkill[]>;
  /** Installs AVA's skills for the agent, or brings them up to date. */
  installAvaSkills: (agent: AgentKind) => Promise<void>;
  removeAvaSkills: (agent: AgentKind) => Promise<void>;
  /** Assigns someone to a task: a person of the project found by GitHub login or name, or added. */
  assignPerson: (projectId: string, taskId: string, person: NewPerson) => Promise<Project>;
  /** Assigns the people of the tasks' GitHub pull requests, once each; the board follows through `project-changed`. */
  syncTaskPeople: (projectId: string) => Promise<void>;
  /** Who committed to the project's GitHub repositories, for the assignee picker. */
  repoPeople: (projectId: string) => Promise<GitHubPerson[]>;
  /** Ctrl+K: the provider's code for the selection (or the cursor, when empty), from an instruction, streamed. */
  inlineEdit: (
    projectId: string,
    provider: AiProviderId,
    model: string | null,
    path: string,
    before: string,
    selection: string,
    after: string,
    instruction: string,
    onChunk: (text: string) => void,
  ) => Promise<string>;
  aiProviders: () => Promise<AiProvider[]>;
  /** Installed and signed in; Copilot's language server starts if it is not running. */
  aiProviderStatus: (id: AiProviderId) => Promise<AiProviderStatus>;
  /** Cursor opens its sign-in page; Copilot answers with GitHub's device code (null: signed in already). */
  aiSignIn: (id: AiProviderId) => Promise<CopilotDeviceCode | null>;
  aiSignOut: (id: AiProviderId) => Promise<void>;
  /** Starts Copilot's language server ahead of the first suggestion. */
  aiWarmUp: () => Promise<void>;
  /** Installs Copilot's language server in AVA's data folder, with npm. */
  copilotInstall: () => Promise<void>;
  /** Opens GitHub for the device code and waits until it is entered. */
  copilotFinishSignIn: (command: unknown) => Promise<{ status: string; user: string | null }>;
  /** Copilot's ghost text at the cursor (`line`, `character`, from 0, UTF-16). */
  copilotComplete: (
    projectId: string,
    path: string,
    text: string,
    line: number,
    character: number,
    options: { tabSize: number; insertSpaces: boolean; invoked: boolean; timeoutMs: number },
  ) => Promise<CopilotItem[]>;
  /** Tells Copilot a suggestion was shown, or accepted. */
  copilotFeedback: (item: unknown, accepted: boolean) => Promise<void>;
  pickVault: () => Promise<string | null>;
  /** Lays the vault and the project's folder out when missing, and lists its notes. */
  projectMemory: (projectId: string, vault: string) => Promise<ProjectMemory>;
  /** The projects whose folders have memories in Claude Code's auto-memory. */
  claudeMemories: () => Promise<ProjectMemories[]>;
  /** Copies the picked memories into the project's vault folder; `remove` renames the originals `.moved`. */
  importClaudeMemories: (projectId: string, paths: string[], remove: boolean) => Promise<MemoryImportResult>;
  /** The accounts and agents to go on with after a usage limit, best first. */
  limitFallbacks: (projectId: string | null, agent: AgentKind, account: string | null) => Promise<LimitFallback[]>;
  /** The prompt for the agent that takes over in `folder`: the task, the changes so far, the last message. */
  limitHandover: (projectId: string, folder: string, taskId: string | null, from: AgentKind) => Promise<string>;
  /** The agents stopped by a usage limit that AVA can resume when it resets. */
  limitStops: () => Promise<LimitStop[]>;
  /** Resumes the agents stopped in `folder` when their limit resets, or no longer. Answers the stops as they are now. */
  limitResume: (folder: string) => Promise<LimitStop[]>;
  limitResumeCancel: (folder: string) => Promise<LimitStop[]>;
  /** The conversations due whose terminal or chat is gone, each given once. */
  limitTakeReopens: () => Promise<LimitReopen[]>;
  /** The subagents the newest conversation in `folder` launched (Claude Code's or Codex's). */
  sessionSubagents: (folder: string) => Promise<SessionSubagents>;
  /** How many subagents each folder's conversation launched, and how many run: for the sidebar. */
  subagentCounts: (folders: string[]) => Promise<SubagentCount[]>;
  /** A subagent's whole transcript, read-only. */
  subagentTranscript: (folder: string, id: string) => Promise<SubagentStep[]>;
  /** `subagents-changed` is sent when the folder's subagents change, until as many `unwatchSubagents`. */
  watchSubagents: (folder: string) => Promise<void>;
  unwatchSubagents: (folder: string) => Promise<void>;
  /** Opens (or brings to the front) the pop-out window `label`, showing `spec` (lib/popout.ts). */
  popoutOpen: (label: string, title: string, spec: unknown) => Promise<void>;
  /** Changes what the open pop-out window `label` shows, leaving it where it is; nothing once it closed. */
  popoutUpdate: (label: string, title: string, spec: unknown) => Promise<void>;
  /** What the pop-out window `label` shows; null once it closed. */
  popoutSpec: (label: string) => Promise<unknown>;
  popoutClose: (label: string) => Promise<void>;
  popoutFocus: (label: string) => Promise<void>;
  readNote: (projectId: string, vault: string, path: string) => Promise<string>;
  writeNote: (projectId: string, vault: string, path: string, text: string) => Promise<void>;
  /** Lays the whole vault out (a folder per project) and lists its notes, newest first. */
  vaultNotes: (vault: string) => Promise<VaultNote[]>;
  readVaultNote: (vault: string, path: string) => Promise<string>;
  /** Every note, the links between them and their tags, read in one call. */
  vaultGraph: (vault: string) => Promise<VaultGraph>;
  /** Notes whose name or contents contain the query, names first. */
  vaultSearch: (vault: string, query: string) => Promise<VaultHit[]>;
  writeVaultNote: (vault: string, path: string, text: string) => Promise<void>;
  openInEditor: (projectId: string, path: string) => Promise<void>;
  openWithDefault: (projectId: string, path: string) => Promise<void>;
  openInTerminal: (projectId: string, path: string) => Promise<void>;
  /** The editor openInEditor uses (Cursor, VS Code, Zed…), or null for the default app. */
  preferredEditor: () => Promise<string | null>;
  clearProjectPath: (projectId: string) => Promise<Project>;
  projectSkills: (projectId: string) => Promise<ProjectSkills>;
  searchSkills: (query: string) => Promise<SkillHit[]>;
  skillLeaderboard: (board: SkillBoard) => Promise<SkillHit[]>;
  skillAudit: (source: string, skill: string) => Promise<SkillAudit>;
  /** Opens Terminal in the project's folder on `npx skills add`. */
  addSkill: (projectId: string, source: string, skill: string) => Promise<void>;
  removeSkill: (projectId: string, skill: string) => Promise<void>;
  projectMcp: (projectId: string) => Promise<ProjectMcp>;
  searchMcp: (query: string) => Promise<McpHit[]>;
  addMcp: (projectId: string, key: string, config: unknown) => Promise<void>;
  removeMcp: (projectId: string, key: string) => Promise<void>;
  readFile: (projectId: string, path: string) => Promise<FileContent>;
  /** The file again; null when it is still the one with the stamp `known`. */
  rereadFile: (projectId: string, path: string, known: string | null) => Promise<FileContent | null>;
  /** An image of the project's folder, as a `data:` URL. */
  readImage: (projectId: string, path: string) => Promise<string>;
  /** The text formatted by the project's own formatter (oxfmt, Biome, Prettier, rustfmt, Ruff, gofmt). */
  formatFile: (projectId: string, path: string, text: string) => Promise<{ text: string; formatter: string }>;
  /** The language server for a file, started if needed (`lsp.rs`). */
  lspStart: (projectId: string, path: string) => Promise<LspSession>;
  /** Installs a language's server into AVA's `servers/` folder (`lsp_servers.rs`); `ava://lsp-install` follows it. */
  lspInstall: (language: string) => Promise<void>;
  /** A language server's edit of files no editor holds, applied on disk (`lsp_edits.rs`). */
  lspApplyEdit: (projectId: string, operations: FileOperation[]) => Promise<void>;
  /** The open folder's `.vscode/settings.json`, under the project's own settings. */
  workspaceSettings: (projectId: string) => Promise<Record<string, unknown>>;
  /** What `.editorconfig` says for a file. */
  editorConfig: (projectId: string, path: string) => Promise<EditorConfig>;
  /** Source control: staged, unstaged and conflicted changes, the branch and its upstream; null outside a repository. */
  scmStatus: (projectId: string) => Promise<Scm | null>;
  scmStage: (projectId: string, paths: string[]) => Promise<void>;
  scmUnstage: (projectId: string, paths: string[]) => Promise<void>;
  /** Unstaged changes thrown away: tracked files back to their staged text, new ones to the Trash. */
  scmDiscard: (projectId: string, paths: string[]) => Promise<void>;
  /** A file's text in the index (`index`), else at HEAD; empty when it is not there. */
  scmShow: (projectId: string, path: string, index: boolean) => Promise<string>;
  /** The staged text the gutter compares a file with; null for a file git does not track. */
  scmBase: (projectId: string, path: string) => Promise<string | null>;
  /** Who last changed a line (from 1) of the saved file; null for a line not committed yet. */
  scmBlame: (projectId: string, path: string, line: number) => Promise<ScmBlame | null>;
  /**
   * Stages `changes` between a file's staged text and `text` (the editor's; the saved file without), or with `unstage`
   * takes them out of the index (`changes` then go from HEAD to the staged text). A patch through `git apply --cached`.
   */
  scmStageChanges: (
    projectId: string,
    path: string,
    changes: LineChange[],
    text: string | null,
    unstage: boolean,
  ) => Promise<void>;
  /** The commits that touched a file, newest first, following renames (the Timeline). */
  scmFileLog: (projectId: string, path: string) => Promise<ScmCommit[]>;
  /** The recent commits of every branch, remote and tag, in topological order: the graph. */
  scmGraph: (projectId: string) => Promise<ScmCommit[]>;
  /** The files a commit changed, against its first parent. */
  scmCommitFiles: (projectId: string, hash: string) => Promise<ScmChange[]>;
  /** A file's text in a commit (`rev`: a hash, `hash^` its parent); empty when the file is not there. */
  scmShowAt: (projectId: string, path: string, rev: string) => Promise<string>;
  /** A conflicted file's base, current and incoming versions, for the merge editor. */
  scmMergeSides: (projectId: string, path: string) => Promise<MergeSides>;
  /** Commits what is staged (`all`: everything); `amend` rewrites the last commit. The new short hash. */
  scmCommit: (projectId: string, message: string, amend: boolean, all: boolean) => Promise<string>;
  scmSync: (projectId: string, action: ScmAction) => Promise<void>;
  scmBranches: (projectId: string) => Promise<ScmBranch[]>;
  scmCheckout: (projectId: string, name: string, create: boolean) => Promise<void>;
  /** Saves with the file's own encoding and line endings, or the ones given. */
  /** Saves a file; its new stamp. */
  writeFile: (projectId: string, path: string, text: string, encoding?: Encoding, eol?: Eol) => Promise<string>;
  /** Every file git would show, relative to the folder: quick open. */
  listFiles: (projectId: string) => Promise<string[]>;
  /** The processes of a chat's agent (`id` from `chatOpen`), parents before children. */
  chatProcesses: (id: number) => Promise<ChatProcess[]>;
  /** A file outside the project's folder that the chat's agent read or wrote (an absolute path), read only. */
  chatFile: (chatId: string, path: string) => Promise<FileContent>;
  /** The composer's pickers: the model, effort or permission mode of a running chat; null leaves one as it is. */
  chatConfigure: (id: number, model: string | null, effort: string | null, mode: string | null) => Promise<void>;
  /** A file dropped or pasted in the composer, kept in a temporary folder: its path, to send with the message. */
  chatStageFile: (file: File) => Promise<string>;
  /** This Mac's name as its owner gave it (`Mac mini de Théo`). */
  machineName: () => Promise<string>;
  searchText: (projectId: string, options: SearchOptions) => Promise<SearchResult>;
  /** A new empty file or folder in `dir`; resolves to its path. */
  createEntry: (projectId: string, dir: string, name: string, folder: boolean) => Promise<string>;
  renameEntry: (projectId: string, path: string, name: string) => Promise<string>;
  duplicateEntry: (projectId: string, path: string) => Promise<string>;
  /** Copies, or moves when `cut`, into `dir`. */
  pasteEntries: (projectId: string, paths: string[], dir: string, cut: boolean) => Promise<string[]>;
  /** To the Trash. */
  trashEntries: (projectId: string, paths: string[]) => Promise<void>;
  /** The imports that moves already made change, in each file; written when `apply`. */
  updateImports: (
    projectId: string,
    moves: [string, string][],
    apply: boolean,
  ) => Promise<{ path: string; count: number }[]>;
  /** Moves each `[from, to]` to exactly `to`: undoing a move or a rename. */
  moveEntries: (projectId: string, moves: [string, string][]) => Promise<void>;
  /** The project's scripts and tasks, for the Run view. */
  projectScripts: (projectId: string) => Promise<Script[]>;
  /** A file dropped from Finder, written into `dir`; resolves to its path. */
  importFile: (projectId: string, dir: string, name: string, bytes: Uint8Array) => Promise<string>;
  importFolder: (projectId: string, dir: string, name: string) => Promise<string>;
  /** Problems in a file from the project's linters; `types` adds the TypeScript compiler (slower). */
  lintFile: (projectId: string, path: string, types: boolean) => Promise<LintResult>;
  /** The problems of the whole open folder, from its own linters. */
  lintProject: (projectId: string) => Promise<ProjectProblems>;
  settingsFile: () => Promise<SettingsFile>;
  /** `null` takes the setting out of the file, back to its default. */
  setSetting: (key: string, value: unknown) => Promise<SettingsFile>;
  /** Sets the Dock icon from a base64 PNG while AVA runs; `null` puts back the app's own. */
  setAppIcon: (png: string | null) => Promise<void>;
  iconBackgrounds: () => Promise<IconBackground[]>;
  generateIconBackground: (prompt: string) => Promise<IconBackground>;
  deleteIconBackground: (id: string) => Promise<void>;
  openSettingsFile: () => Promise<void>;
  /** keybindings.json, beside settings.json: the user's shortcuts. */
  keybindingsFile: () => Promise<KeybindingsFile>;
  openKeybindingsFile: () => Promise<void>;
  saveKeybindings: (entries: unknown[]) => Promise<KeybindingsFile>;
  /** VS Code's, Cursor's and Windsurf's keybindings.json, those found. */
  editorKeybindings: () => Promise<EditorKeybindings[]>;
  /** The user's snippets and the project's; `errors` are the files that could not be read, and why. */
  snippets: (projectId: string | null) => Promise<{ snippets: Snippet[]; errors: string[] }>;
  openSnippets: () => Promise<void>;
  /** Copies the snippet files of VS Code, Cursor and Windsurf that AVA has not; how many. */
  importSnippets: () => Promise<number>;
  customThemes: () => Promise<VsCodeTheme[]>;
  installedThemes: () => Promise<InstalledTheme[]>;
  importTheme: (file: string, label: string | null, uiTheme: string | null) => Promise<VsCodeTheme>;
  removeTheme: (id: string) => Promise<void>;
  /** The system's file picker for a theme's JSON; null when cancelled. */
  pickThemeFile: () => Promise<string | null>;
  /** The project's tests, by runner; `refresh` lists them again. */
  testDiscover: (projectId: string, refresh: boolean) => Promise<TestRunner[]>;
  /** Runs tests (all of a runner's without targets), its output streamed to `onOutput`. */
  testRun: (
    projectId: string,
    runnerId: string,
    targets: TestTarget[],
    onOutput: (chunk: string) => void,
  ) => Promise<TestRunOutput>;
  testStop: (projectId: string, runnerId: string) => Promise<void>;
  /** The Run and Debug view's configurations: launch.json's, or AVA's own for the open file and Cargo. */
  dapConfigurations: (projectId: string, file: string | null) => Promise<DebugConfigurations>;
  /** The debug adapters AVA knows, installed or not. */
  dapAdapters: () => Promise<DebugAdapterStatus[]>;
  /** Installs a debug adapter into AVA's servers folder, its steps to `onProgress`. */
  dapInstall: (adapter: DebugAdapterId, onProgress: (step: string) => void) => Promise<void>;
  /** Starts debugging; the sessions' messages go to `onMessage`. Resolves with the first session's id once it runs. */
  dapStart: (
    projectId: string,
    config: Record<string, unknown>,
    file: string | null,
    onMessage: (message: DapMessage) => void,
  ) => Promise<string>;
  /** A DAP request to a session (`stackTrace`, `evaluate`…): its response's body. */
  dapRequest: (session: string, command: string, args: Record<string, unknown>) => Promise<unknown>;
  /** Stops the session and the ones around it, the program with them. */
  dapStop: (session: string) => Promise<void>;
  /** The text of a frame's source outside the project, from the adapter or the disk. */
  debugSource: (session: string, source: Record<string, unknown>) => Promise<string>;
  /** The exceptions a project stops on, by adapter; an adapter not there keeps its defaults. */
  debugExceptionFilters: (projectId: string) => Promise<Record<string, string[]>>;
  debugSetExceptionFilters: (
    projectId: string,
    adapter: DebugAdapterId,
    filters: string[],
  ) => Promise<Record<string, string[]>>;
  /** The user's processes, the newest first, for `${command:pickProcess}`. */
  debugProcesses: () => Promise<DebugProcess[]>;
  /** The launch configuration that debugs a test alone. */
  testDebugConfig: (projectId: string, runnerId: string, target: TestTarget) => Promise<Record<string, unknown>>;
  debugBreakpoints: (projectId: string) => Promise<Breakpoint[]>;
  /** Saves a file's breakpoints (sent to the sessions running); the project's breakpoints back. */
  debugSetBreakpoints: (projectId: string, path: string, breakpoints: Breakpoint[]) => Promise<Breakpoint[]>;
  /** settings.json changed: keep awake, quota tracking and agent accounts take its values. */
  syncSettings: () => Promise<void>;
  /** The font families installed on this Mac. */
  listFonts: () => Promise<{ name: string; mono: boolean }[]>;
  /** macOS's Reduce transparency (Accessibility › Display): the glass turns solid. */
  reduceTransparency: () => Promise<boolean>;
  /** The global bots. */
  /** Home's chat: its conversations, the most recent first. */
  homeChats: () => Promise<HomeChat[]>;
  homeChatSave: (chat: HomeChat) => Promise<HomeChat[]>;
  /** Forgets a conversation and its transcript in AVA. */
  homeChatDelete: (id: string) => Promise<HomeChat[]>;
  listBots: () => Promise<Bot[]>;
  /** Creates or changes a global bot; the global bots as they now are. A new one joins every project. */
  saveBot: (bot: BotInput) => Promise<Bot[]>;
  /** Deletes a global bot and its members in every project. */
  deleteBot: (botId: string) => Promise<Bot[]>;
  /** Whether Codex is installed, so it can draw a bot's avatar. */
  canDrawBotAvatar: () => Promise<boolean>;
  /** Codex draws a square avatar for a bot from its name and role (about a minute); the picture as a data URL. */
  drawBotAvatar: (name: string, role: string) => Promise<string>;
  saveProjectBot: (projectId: string, bot: BotInput) => Promise<Project>;
  deleteProjectBot: (projectId: string, botId: string) => Promise<Project>;
  addMember: (projectId: string, botId: string, runtime: AgentKind | null) => Promise<Project>;
  saveMember: (projectId: string, member: MemberFields) => Promise<Project>;
  /** Saves the team's org chart: places, departments, reporting lines. */
  saveTeamChart: (projectId: string, chart: OrgChart) => Promise<Project>;
  /** Takes a member out of the team; a global bot's is turned off instead. */
  deleteMember: (projectId: string, memberId: string) => Promise<Project>;
  /** A project's messages, oldest first. */
  projectMessages: (projectId: string) => Promise<TeamMessage[]>;
  /** The user writes to a member, a bot (`bot:<id>`), the team or the lead. */
  sendMessage: (projectId: string, to: string, body: string, taskId: string | null) => Promise<TeamMessage[]>;
  readMessages: (projectId: string) => Promise<void>;
  /** Where a member's memory is in the vault; null without a vault. */
  memberMemory: (projectId: string, memberId: string) => Promise<MemberMemory | null>;
  agentEvents: (projectId: string | null, memberId: string | null, limit?: number) => Promise<AgentEvent[]>;
  /** The "needs you" inbox across the projects. */
  inbox: () => Promise<Inbox>;
  /** Puts an item aside until `until` (milliseconds). */
  inboxSnooze: (id: string, until: number) => Promise<Inbox>;
  /** Brings a snoozed item back now. */
  inboxWake: (id: string) => Promise<Inbox>;
  /** Done with an item: it leaves the inbox for good. */
  inboxDismiss: (id: string) => Promise<Inbox>;
  /** Answer an open ask: the agent gets it. */
  askReply: (id: string, reply: AskReply) => Promise<Inbox>;
  /** Decline an open ask, with a note if any: the agent decides itself. */
  askSkip: (id: string, note: string | null) => Promise<Inbox>;
  /** The count on the Dock icon, and a macOS notification when a title is given. */
  inboxAlert: (count: number, title: string | null, body: string | null) => Promise<void>;
  /** The pull requests the CI loop watches, with their checks. */
  ciStatus: () => Promise<PullCi[]>;
  /** Looks at a pull request's checks again now (every one without a link). */
  ciRefresh: (url: string | null) => Promise<void>;
  /** Fix it: the prompt with the failing step's log, and the session on the branch. */
  ciFixPlan: (url: string) => Promise<CiFixPlan>;
  /** A GitHub pull request or a GitLab merge request, read now. */
  pullView: (url: string) => Promise<PullView>;
  /** Approves it or requests changes (a comment needed then); the pull request read again. */
  pullReview: (url: string, verdict: 'approve' | 'requestChanges', body: string) => Promise<PullView>;
  /** Merges it with `method`, or adds it to its merge queue when its base has one. */
  pullMerge: (url: string, method: string, options?: MergeOptions) => Promise<PullView>;
  /** Takes back auto-merge. */
  pullAutoMergeOff: (url: string) => Promise<PullView>;
  /** Marks it ready for review, or a draft again. */
  pullSetDraft: (url: string, draft: boolean) => Promise<PullView>;
  /** Deletes its head branch, once merged or closed. */
  pullDeleteBranch: (url: string) => Promise<PullView>;
  /** Its changed files and the commits its diff is between. */
  pullFiles: (url: string) => Promise<PullFiles>;
  /** A file's text before and after. */
  pullFileTexts: (url: string, file: PullFile, baseSha: string, headSha: string) => Promise<FileTexts>;
  pullCommits: (url: string) => Promise<PullCommit[]>;
  /** Its threads on lines and its comments. */
  pullDiscussion: (url: string) => Promise<PullDiscussion>;
  pullComment: (url: string, body: string) => Promise<PullDiscussion>;
  pullThreadStart: (url: string, place: LinePlace, body: string) => Promise<PullDiscussion>;
  pullThreadReply: (url: string, threadId: string, body: string) => Promise<PullDiscussion>;
  pullThreadResolve: (url: string, threadId: string, resolved: boolean) => Promise<PullDiscussion>;
  /** Its pipelines (GitHub Actions' runs on its head, GitLab's pipelines), newest first. */
  pullPipelines: (url: string) => Promise<Pipeline[]>;
  /** A job's log, its last lines. */
  pullJobLog: (url: string, jobId: string) => Promise<string>;
  pullPipelineAction: (url: string, pipelineId: string, action: PipelineAction) => Promise<Pipeline[]>;
  pullJobAction: (url: string, jobId: string, action: PipelineAction) => Promise<Pipeline[]>;
  /** Fix it went to the agent's terminal: counted. */
  ciFixSent: (url: string, sha: string) => Promise<void>;
  /** Fix it without a terminal: a headless run on the pull request's branch. */
  ciFixRun: (url: string, prompt: string) => Promise<Run>;
  memberStates: () => Promise<Record<string, MemberState>>;
  projectSessions: (projectId: string) => Promise<ProjectSessions>;
  /** Creates the branch and its worktree, then starts the agent in it if one is given; resolves to its id. */
  createSession: (projectId: string, session: NewSession) => Promise<string>;
  sessionAgent: (projectId: string, path: string, kind: AgentKind) => Promise<void>;
  /** The Codex conversation started in `cwd` at or after `since` (ISO), if any. */
  codexConversation: (cwd: string, since: string) => Promise<string | null>;
  openSession: (projectId: string, path: string, app: 'editor' | 'terminal') => Promise<void>;
  /** Removes the worktree and its uncommitted changes; the branch too when `deleteBranch`. */
  removeSession: (projectId: string, path: string, deleteBranch: boolean) => Promise<void>;
  /** Adds a repository to a running multi-repo session: a worktree on its branch. */
  addSessionRepo: (projectId: string, path: string, serviceId: string, base: string | null) => Promise<void>;
  /** Drops a repository from a multi-repo session: its worktree, and its branch when asked. */
  removeSessionRepo: (projectId: string, path: string, member: string, deleteBranch: boolean) => Promise<void>;
  /** Takes worktrees made outside AVA into its sessions. */
  importSessions: (projectId: string, paths: string[]) => Promise<void>;
  /** Moves the worktrees outside `~/ava/sessions/<folder>` into it, keeping the sessions. */
  moveWorktreesIntoAva: (projectId: string) => Promise<MoveReport>;
  /** Another name for a session; its folder and branch keep theirs. */
  renameSession: (projectId: string, path: string, name: string) => Promise<void>;
  /** The session's ports and database; `.env.ava` written again. */
  sessionIsolation: (path: string) => Promise<Isolation>;
  setSessionGoal: (
    projectId: string,
    path: string,
    text: string,
    agent: AgentKind | null,
    maxTurns: number | null,
  ) => Promise<GoalStart>;
  /** Answers what to tell the agent (`/goal clear`), if anything. */
  clearSessionGoal: (projectId: string, path: string) => Promise<string | null>;
  sessionGoalTurn: (projectId: string, path: string, said: string | null) => Promise<GoalStep | null>;
  /** Asks a question aside (`/btw`): a read-only headless run in the session's folder. */
  sessionAside: (projectId: string, path: string, question: string, agent: AgentKind | null) => Promise<Run>;
  sessionAsides: (path: string) => Promise<Run[]>;
  mcpSharing: (projectId: string) => Promise<McpSharing>;
  setMcpShared: (projectId: string, name: string, shared: boolean) => Promise<void>;
  /** Chooses the worktree the explorer works in; null is the project's folder. */
  setWorkspace: (projectId: string, path: string | null) => Promise<Project>;
  addService: (projectId: string, name: string, repoUrl: string) => Promise<Project>;
  /** Reads the service's repository: its manifest and, for a monorepo, its packages. */
  inspectService: (projectId: string, serviceId: string) => Promise<Project>;
  /** Adds the monorepo packages at `paths` as sub-services. */
  splitService: (projectId: string, serviceId: string, paths: string[]) => Promise<Project>;
  updateService: (projectId: string, serviceId: string, name: string, repoUrl: string) => Promise<Project>;
  setServiceIcon: (projectId: string, serviceId: string, icon: ServiceIcon | null) => Promise<Project>;
  addServices: (projectId: string, services: NewService[]) => Promise<Project>;
  removeService: (projectId: string, serviceId: string) => Promise<Project>;
  createTask: (projectId: string, task: NewTask) => Promise<Project>;
  updateTask: (projectId: string, taskId: string, fields: TaskFields) => Promise<Project>;
  /** Puts the task in `status`, before `beforeId`, or last. */
  moveTask: (projectId: string, taskId: string, status: TaskStatus, beforeId: string | null) => Promise<Project>;
  /**
   * Sets the board's columns. The tasks of a column that goes move to `moves[columnId]`, else to the first column of
   * the same category.
   */
  setWorkflow: (projectId: string, columns: WorkflowColumn[], moves: Record<string, string>) => Promise<Project>;
  /** Sets the project's properties; the values of a property or an option that goes are dropped. */
  setProperties: (projectId: string, properties: Property[]) => Promise<Project>;
  /** Sets a service's values of the project's properties. */
  setServiceProperties: (projectId: string, serviceId: string, values: PropertyValues) => Promise<Project>;
  /** Turns the project's sprints on or off; off, they are kept out of sight. */
  setSprintsEnabled: (projectId: string, enabled: boolean) => Promise<Project>;
  /** Adds a sprint (an empty id) or changes one's name, dates, goal and capacity. */
  saveSprint: (projectId: string, sprint: Sprint) => Promise<Project>;
  /** Starts a planned sprint: its points become its commitment. One runs at a time. */
  startSprint: (projectId: string, sprintId: string) => Promise<Project>;
  /** Closes a sprint, keeping its numbers; its unfinished tasks go where `rollover` says. */
  closeSprint: (projectId: string, sprintId: string, rollover: SprintRollover) => Promise<Project>;
  /** Deletes a sprint; its tasks are planned into none. */
  deleteSprint: (projectId: string, sprintId: string) => Promise<Project>;
  /** Deletes the task and its sub-tasks. */
  deleteTask: (projectId: string, taskId: string) => Promise<Project>;
  addTaskComment: (projectId: string, taskId: string, body: string) => Promise<Project>;
  deleteTaskComment: (projectId: string, taskId: string, commentId: string) => Promise<Project>;
  saveTaskView: (projectId: string, view: TaskView) => Promise<Project>;
  deleteTaskView: (projectId: string, viewId: string) => Promise<Project>;
  /** The annotations of browser pages as one Markdown message for an agent. */
  annotationsMessage: (annotations: Annotation[]) => Promise<string>;
  agentsOverview: () => Promise<AgentsOverview>;
  /** The models OpenCode or Kilo can run (`provider/model`), custom providers of the user's config included; none for
   * the other agents. Kept ten minutes by the backend, `refresh` to ask the CLI again. */
  /** OpenCode's or Kilo's models (`<cli> models`); in a project's folder when `projectId` is given, its own config's too. */
  agentModels: (kind: AgentKind, refresh?: boolean, projectId?: string | null) => Promise<string[]>;
  /** Adds an account and opens Terminal on its sign-in. */
  addAgentAccount: (kind: AgentKind, label: string) => Promise<null>;
  agentSignIn: (accountId: string) => Promise<null>;
  /** Opens the agent in Terminal with this account. */
  openAgent: (accountId: string, cwd: string | null) => Promise<null>;
  setActiveAgent: (kind: AgentKind, accountId: string) => Promise<null>;
  removeAgentAccount: (accountId: string) => Promise<null>;
  enableClaudeQuota: () => Promise<null>;
  disableClaudeQuota: () => Promise<null>;
  usageReport: (days: number) => Promise<UsageReport>;
  keepAwakeStatus: () => Promise<KeepAwakeStatus>;
  setKeepAwake: (mode: KeepAwakeMode) => Promise<KeepAwakeStatus>;
  /** macOS privacy permissions AVA's features need; never triggers a system prompt. */
  macosPermissions: () => Promise<MacosPermission[]>;
  /** Windows: the WSL distro AVA runs its tools in. */
  wslStatus: () => Promise<WslStatus>;
  /** Windows: the installed WSL distros, for settings.json's `wsl.distro`; none elsewhere. */
  wslDistros: () => Promise<WslDistros>;
  /** Opens the System Settings privacy pane for this permission. */
  openMacosPermission: (id: MacosPermissionId) => Promise<void>;
  cliUpdates: () => Promise<CliUpdate[]>;
  /** Runs the CLI's own update in Terminal. */
  cliUpdate: (kind: AgentKind) => Promise<void>;
  resources: () => Promise<Resources>;
  watchdogStatus: () => Promise<WatchdogStatus>;
  /** A ticket to start an agent: free to go, or queued until the machine has room. */
  watchdogAdmit: (projectId: string, label: string) => Promise<WatchdogAdmission>;
  watchdogStartAnyway: (ticket: number) => Promise<WatchdogStatus>;
  watchdogCancel: (ticket: number) => Promise<WatchdogStatus>;
  /** Asks an agent's process to end; refused for anything that is not an agent. */
  stopAgentProcess: (pid: number) => Promise<void>;
  /** A project's runs, or every run (null, Home), newest first. */
  listRuns: (projectId: string | null) => Promise<Run[]>;
  startRun: (projectId: string | null, taskId: string | null, title: string, spec: RunSpec) => Promise<Run>;
  cancelRun: (id: string) => Promise<void>;
  runTranscript: (id: string) => Promise<RunEntry[]>;
  /** A project's delegations (every one's for null), newest first, and their numbers. */
  listDelegations: (projectId: string | null) => Promise<Delegations>;
  /** Stops a delegation, its runs and the delegations its child started. */
  cancelDelegation: (id: string) => Promise<void>;
  /** Checks an interactive child's work now. */
  verifyDelegation: (id: string) => Promise<void>;
  /** Lets a delegation that hit a cap go on (or accepts it as it is, after a review asking for changes). */
  approveDelegation: (id: string) => Promise<void>;
  /** A project's automations, or every one (null, Home: its own first). */
  listAutomations: (projectId: string | null) => Promise<Automation[]>;
  saveAutomation: (automation: AutomationInput) => Promise<AutomationRecord>;
  setAutomationEnabled: (id: string, enabled: boolean) => Promise<void>;
  deleteAutomation: (id: string) => Promise<void>;
  /** Starts it now, whatever its trigger (on the task when given). */
  runAutomationNow: (id: string, taskId: string | null) => Promise<Run>;
  automationTemplates: () => Promise<AutomationTemplate[]>;
  listeningPorts: () => Promise<Port[]>;
  /** The design canvas of the copy the Design view shows (`.ava/design/canvas.json`); a missing file is a blank one. */
  designCanvasOpen: (projectId: string) => Promise<CanvasState>;
  /** Applies a batch to the canvas of `root`, which must still be the copy shown. */
  designCanvasApply: (projectId: string, root: string, label: string, changes: Change[]) => Promise<CanvasState>;
  designCanvasUndo: (projectId: string, root: string) => Promise<CanvasState>;
  designCanvasRedo: (projectId: string, root: string) => Promise<CanvasState>;
  /** Reads the canvas file again, when it changed on disk. */
  designCanvasRefresh: (projectId: string) => Promise<CanvasState>;
  designCanvasHistory: (projectId: string) => Promise<HistoryItem[]>;
  /** Where an element of a page is written, the best first; several when nothing tells them apart. */
  designSourceFind: (projectId: string, root: string, picked: Picked) => Promise<SourcePlace[]>;
  /** Writes an element's classes or text there, as a step of the canvas's history. */
  designSourceWrite: (
    projectId: string,
    root: string,
    at: { file: string; hash: string; start: number },
    label: string,
    write: SourceWrite,
  ) => Promise<{ state: CanvasState; hash: string; classes: string[] }>;
  /** Adds a frame and, by default, its twin (the Desktop and Phone pair). */
  designFrameAdd: (projectId: string, root: string, spec: NewFrame) => Promise<CanvasState>;
  /** Keeps a capture, a frame's thumbnail or an image asset; answers its path below the root. */
  designMediaSave: (
    projectId: string,
    kind: 'capture' | 'thumbnail' | 'asset',
    bytes: Uint8Array,
    meta: { frame?: string; name?: string; root?: string },
  ) => Promise<string>;
  /** An image of the design (`.ava/design/…`) as a `data:` URL. */
  designMediaUrl: (projectId: string, file: string) => Promise<string>;
  /** Asks for an image file; its path, or null when cancelled. */
  designPickImage: (projectId: string) => Promise<string | null>;
  /** Keeps the image at `path` as an asset; answers its path below the root. */
  designAssetFromPath: (projectId: string, path: string) => Promise<string>;
  /** Saves an exported PNG in `~/Downloads`; answers where. */
  designExportPng: (bytes: Uint8Array, name: string) => Promise<string>;
  /** How the project's dev server starts: what was saved, else a guess from its scripts. */
  designServerConfig: (projectId: string) => Promise<DesignServerConfig>;
  designServerSetConfig: (projectId: string, config: DesignServerConfig) => Promise<void>;
  /** Starts the design server of the copy shown, in a terminal tab (`design-server-run`). */
  designServerStart: (projectId: string) => Promise<ServerStatus>;
  designServerStop: (projectId: string) => Promise<ServerStatus>;
  designServerStatus: (projectId: string) => Promise<ServerStatus>;
  /** Draws this window's pages `times` denser (1: as the screen is), for a canvas zoomed in; macOS only. */
  designSharpness: (times: number) => Promise<void>;
  /** Answers a screenshot the backend asked for (`ava://design-capture`); `width` and `height` are the node's CSS size. */
  designCaptureDone: (
    requestId: string,
    png: string | null,
    error: string | null,
    width: number | null,
    height: number | null,
  ) => Promise<void>;
  gitHubAccount: () => Promise<GitHubAccount | null>;
  gitHubCliStatus: () => Promise<GitHubCliStatus>;
  railwayStatus: () => Promise<RailwayCliStatus>;
  railwayProjects: () => Promise<RailwayProject[]>;
  railwayOverview: (railwayProjectId: string) => Promise<RailwayOverview>;
  /** Usage over the month so far; the charts follow one environment (all when null). */
  railwayUsage: (railwayProjectId: string, environmentId: string | null) => Promise<RailwayUsage>;
  /** An environment as a canvas: its services, databases and volumes, and who reads whose variables. */
  railwayEnvironment: (railwayProjectId: string, environmentId: string) => Promise<RailwayCanvas>;
  /** A service's deployments, newest first, 20 a page (`after`: the last page's `next`). */
  railwayDeployments: (
    railwayProjectId: string,
    environmentId: string,
    serviceId: string,
    after: string | null,
  ) => Promise<RailwayDeploymentPage>;
  /** A deployment's build or deploy logs; `since` (ISO 8601) reads only what came after, to follow it. */
  railwayLogs: (
    railwayProjectId: string,
    deploymentId: string,
    kind: RailwayLogKind,
    since: string | null,
  ) => Promise<RailwayLogLine[]>;
  railwayServiceMetrics: (
    railwayProjectId: string,
    environmentId: string,
    serviceId: string,
  ) => Promise<RailwayServiceMetrics>;
  /** Redeploys, restarts or rolls back to a deployment. */
  railwayDeploymentAction: (railwayProjectId: string, deploymentId: string, action: RailwayAction) => Promise<void>;
  /** Links a Railway project (null unlinks it). */
  setRailwayProject: (projectId: string, railwayProjectId: string | null) => Promise<void>;
  /** The integrations connected for every project. */
  integrationsGlobal: () => Promise<ProjectIntegration[]>;
  /**
   * Connects an integration for a project, or for every project when `projectId` is null; or updates it: an empty key
   * keeps the one saved. Gives back that scope's integrations.
   */
  integrationConnect: (
    projectId: string | null,
    id: string,
    keys: Record<string, string>,
  ) => Promise<ProjectIntegration[]>;
  /** Disconnects it; in a project with a global one, goes back to that one. */
  integrationDisconnect: (projectId: string | null, id: string) => Promise<ProjectIntegration[]>;
  /** The services AVA can connect. */
  integrationsCatalog: () => Promise<CatalogIntegration[]>;
  /** The integrations that apply to a project, and where each comes from. */
  integrationsResolved: (projectId: string) => Promise<ResolvedIntegration[]>;
  /** A key's value once Touch ID or the password says so; null when cancelled. */
  integrationReveal: (projectId: string | null, id: string, key: string) => Promise<string | null>;
  /** The integrations' servers and where each stands in the project's `.mcp.json`. */
  integrationServers: (projectId: string) => Promise<IntegrationServers>;
  /** Adds an integration's server to `.mcp.json`; `replace` takes out the entry that ran it before. */
  integrationServerAdd: (projectId: string, id: string, replace: string | null) => Promise<void>;
  integrationServerRemove: (projectId: string, id: string) => Promise<void>;
  /** Stops suggesting to connect a service the project's `.mcp.json` uses. */
  integrationDismiss: (projectId: string, id: string) => Promise<void>;
  connectGitHub: () => Promise<GitHubAccount>;
  disconnectGitHub: () => Promise<null>;
  gitHubRepos: () => Promise<GitHubRepo[]>;
  /** The user's own account, then their organizations. */
  gitHubOwners: () => Promise<GitHubOwner[]>;
  gitHubOwnerRepos: (login: string) => Promise<GitHubRepo[]>;
  /** GitLab accounts linked in AVA, one per host. */
  gitLabAccounts: () => Promise<GitLabAccount[]>;
  gitLabCliStatus: () => Promise<GitLabCliState>;
  connectGitLab: (host: string) => Promise<GitLabAccount>;
  disconnectGitLab: (host: string) => Promise<null>;
  /** Every project the account on `host` is a member of. */
  gitLabRepos: (host: string) => Promise<GitHubRepo[]>;
  /** The user's own namespace, then their groups (`kind` `group`, `login` the group's full path). */
  gitLabGroups: (host: string) => Promise<GitHubOwner[]>;
  gitLabGroupRepos: (host: string, group: string) => Promise<GitHubRepo[]>;
  /** Follows a GitHub organization or account, or a GitLab group (`provider` `gitlab` on `host`); null stops. */
  linkProjectOrg: (
    projectId: string,
    login: string | null,
    provider?: 'github' | 'gitlab',
    host?: string | null,
  ) => Promise<Project>;
  dismissOrgRepos: (projectId: string, names: string[]) => Promise<Project>;
  setRepoFocus: (projectId: string, serviceId: string | null) => Promise<Project>;
  locateServiceFolders: (projectId: string) => Promise<Project>;
  cloneService: (projectId: string, serviceId: string) => Promise<Project>;
  folderPlan: (projectId: string) => Promise<FolderPlan>;
  setProjectFolder: (projectId: string, path: string) => Promise<Project>;
  /** The system's folder picker; null when cancelled. */
  pickFolder: (start: string | null) => Promise<string | null>;
  gitHubProfile: () => Promise<GitHubProfile>;
  /** The page's data from a GitLab account (the first linked one without a host), for someone without GitHub. */
  gitLabProfile: (host?: string) => Promise<GitHubProfile>;
  profile: () => Promise<Profile>;
  saveProfile: (profile: Profile) => Promise<Profile>;
  homeLayout: () => Promise<HomeLayout>;
  saveHomeLayout: (layout: HomeLayout) => Promise<HomeLayout>;
  pageTemplates: () => Promise<PageTemplate[]>;
  /** A template's page as it starts: its title and blocks. */
  pageTemplate: (template: string) => Promise<Pick<ProjectPage, 'title' | 'columns' | 'blocks'>>;
  /** A project's Overview pages, in the order they were made. */
  projectPages: (projectId: string) => Promise<ProjectPage[]>;
  /** A new page from a template; an empty title keeps the template's. */
  createProjectPage: (projectId: string, title: string, template: string) => Promise<ProjectPage>;
  saveProjectPage: (projectId: string, page: ProjectPage) => Promise<ProjectPage>;
  deleteProjectPage: (projectId: string, slug: string) => Promise<void>;
  /** What a Grafana dashboard's JSON becomes as a page of the project, its data sources mapped as `mapping` says
   * (uid → source id, empty for none). */
  grafanaPreview: (projectId: string, json: string, mapping: Record<string, string>) => Promise<GrafanaImport>;
  /** Imports a Grafana dashboard's JSON: over the page made from it before (`update`), or as a new page. */
  importGrafanaPage: (
    projectId: string,
    json: string,
    title: string | null,
    mapping: Record<string, string>,
    update: boolean,
  ) => Promise<ProjectPage>;
  /** A page's monitoring blocks as YAML. */
  pageMonitoringYaml: (projectId: string, slug: string) => Promise<string>;
  /** Adds a data source to the project or changes one; an empty secret keeps the saved one. */
  saveDataSource: (
    projectId: string,
    source: DataSourceInput,
    secret: string | null,
  ) => Promise<{ project: Project; id: string }>;
  removeDataSource: (projectId: string, sourceId: string) => Promise<Project>;
  /** Checks that a data source answers. */
  testDataSource: (projectId: string, sourceId: string) => Promise<string>;
  /** A Grafana source's own data sources. */
  grafanaDatasources: (projectId: string, sourceId: string) => Promise<GrafanaDatasource[]>;
  /** A block's series (or tables): over the last `range`, or now (`instant`, for a table), the page's variables in. */
  metricsQuery: (
    projectId: string,
    queries: RunQuery[],
    range: string | null,
    instant: boolean,
    points: number,
    variables: PageVariable[],
  ) => Promise<MetricsAnswer>;
  /** A query variable's choices, its query run on its source. */
  metricsVariableOptions: (
    projectId: string,
    run: { source: string | null; grafana: RunQuery['grafana']; dsType: string | null },
    query: string,
    regex: string | null,
    variables: PageVariable[],
    range: string | null,
  ) => Promise<VarOption[]>;
  /** Any site's icon as a `data:` URL, for a link on the user's page. */
  linkIcon: (url: string) => Promise<string | null>;
  linkPreview: (url: string) => Promise<LinkPreview>;
  geocode: (place: string) => Promise<Place | null>;
  /** A UI error (a render error, an uncaught one), appended to AVA's log file. */
  logUiError: (message: string) => Promise<void>;
};

const tauriBackend: Backend = {
  listProjects: () => invoke('list_projects'),
  projectRail: () => invoke('project_rail'),
  setProjectRail: (rail) => invoke('set_project_rail', { rail }),
  createProject: (name, description, several) => invoke('create_project', { name, description, several }),
  updateProject: (id, name, description) => invoke('update_project', { id, name, description }),
  deleteProject: (id) => invoke('delete_project', { id }),
  setProjectWebsite: (projectId, url) => invoke('set_project_website', { projectId, url }),
  fetchProjectIcon: (projectId) => invoke('fetch_project_icon', { projectId }),
  pickProjectPath: (projectId) => invoke('pick_project_path', { projectId }),
  openProjectFolder: () => invoke('open_project_folder'),
  syncProjectRepo: (projectId) => invoke('sync_project_repo', { projectId }),
  setProjectBanner: (projectId, banner) => invoke('set_project_banner', { projectId, banner }),
  setProjectLogo: (projectId, logo) => invoke('set_project_logo', { projectId, logo }),
  setProjectTabs: (projectId, layout) => invoke('set_project_tabs', { projectId, layout }),
  setProjectAddons: (projectId, addons) => invoke('set_project_addons', { projectId, addons }),
  searchCovers: (query) => invoke('search_covers', { query }),
  repoOverview: (path) => invoke('repo_overview', { path }),
  profileReadme: (login) => invoke('profile_readme', { login }),
  reposSummary: (paths) => invoke('repos_summary', { paths }),
  listDir: (projectId, path) => invoke('list_dir', { projectId, path }),
  gitStatus: (projectId) => invoke('git_status', { projectId }),
  commitSkill: (source) => invoke('commit_skill', { source }),
  generateCommitMessage: (projectId, agent, model, instructions, skill) =>
    invoke('generate_commit_message', { projectId, agent, model, instructions, skill }),
  trackTime: (projectId, day, seconds, detail, hours) =>
    invoke('track_time', { projectId, day, seconds, detail, hours }),
  companionState: () => invoke('companion_state'),
  setCompanionAva: (ava) => invoke('set_companion_ava', { ava }),
  trackCompanionTime: (day, seconds) => invoke('track_companion_time', { day, seconds }),
  companionWindow: (show) => invoke('companion_window', { show }),
  companionHit: (x, y, width, height, held) => invoke('companion_hit', { x, y, width, height, held }),
  setProjectSetting: (projectId, key, value) => invoke('set_project_setting', { projectId, key, value }),
  appReleases: () => invoke('app_releases'),
  appBranchBuilds: () => invoke('app_branch_builds'),
  projectVersions: (projectId) => invoke('project_versions', { projectId }),
  projectReleases: (projectId) => invoke('project_releases', { projectId }),
  sttStatus: () => invoke('stt_status'),
  sttInstall: () => invoke('stt_install'),
  sttSetupWhisper: (onLine) => {
    const channel = new Channel<string>();
    channel.onmessage = onLine;
    return invoke('stt_setup_whisper', { onLine: channel });
  },
  sttDownload: (model, onProgress) => {
    const channel = new Channel<[number, number]>();
    channel.onmessage = ([done, total]) => onProgress(done, total);
    return invoke('stt_download', { model, onProgress: channel });
  },
  sttTranscribe: (model, language, audio) => invoke('stt_transcribe', { model, language, audio }),
  gitFetch: (projectId) => invoke('git_fetch', { projectId }),
  codeComplete: (model, before, after) => invoke('code_complete', { model, before, after }),
  vaultSyncStatus: (vault) => invoke('vault_sync_status', { vault }),
  vaultSync: (vault) => invoke('vault_sync', { vault }),
  vaultPublish: (vault, name, gitlabHost) => invoke('vault_publish', { vault, name, gitlabHost: gitlabHost ?? null }),
  boardMcpUrl: () => invoke('board_mcp_url'),
  boardMcpHeader: () => invoke('board_mcp_header'),
  boardMcpInstall: (agent) => invoke('board_mcp_install', { agent }),
  boardMcpStatus: (agent) => invoke('board_mcp_status', { agent }),
  avaMcpServers: (projectId) => invoke('ava_mcp_servers', { projectId }),
  sharedState: (projectId) => invoke('shared_state', { projectId }),
  sharingServer: () => invoke('sharing_server'),
  shareProject: (projectId, server) => invoke('share_project', { projectId, server }),
  syncSignIn: (server, provider) => invoke('sync_sign_in', { server, provider: provider ?? null }),
  syncSignInProviders: (server) => invoke('sync_sign_in_providers', { server }),
  syncSignInPoll: (server, handle) => invoke('sync_sign_in_poll', { server, handle }),
  syncSession: (server) => invoke('sync_session', { server }),
  syncSignOut: (server) => invoke('sync_sign_out', { server }),
  joinShared: (link) => invoke('join_shared', { link }),
  copyOpenTasks: (from, to) => invoke('copy_open_tasks', { from, to }),
  pendingJoins: () => invoke('pending_joins'),
  cancelJoin: (server, id) => invoke('cancel_join', { server, id }),
  sharedForRepo: (projectId) => invoke('shared_for_repo', { projectId }),
  setSharedMember: (projectId, login, role) => invoke('set_shared_member', { projectId, login, role }),
  declineSharedRequest: (projectId, login) => invoke('decline_shared_request', { projectId, login }),
  setSharedAutoAccept: (projectId, on) => invoke('set_shared_auto_accept', { projectId, on }),
  forceRelease: (projectId, taskId) => invoke('force_release', { projectId, taskId }),
  leaveShared: (projectId) => invoke('leave_shared', { projectId }),
  resolveSharedConflict: (projectId, taskId, keepMine) =>
    invoke('resolve_shared_conflict', { projectId, taskId, keepMine }),
  boardAccess: () => invoke('board_access'),
  setBoardAccess: (access) => invoke('set_board_access', { access }),
  avaSkills: () => invoke('ava_skills'),
  installAvaSkills: (agent) => invoke('install_ava_skills', { agent }),
  removeAvaSkills: (agent) => invoke('remove_ava_skills', { agent }),
  assignPerson: (projectId, taskId, person) => invoke('assign_person', { projectId, taskId, person }),
  syncTaskPeople: (projectId) => invoke('sync_task_people', { projectId }),
  repoPeople: (projectId) => invoke('repo_people', { projectId }),
  inlineEdit: (projectId, provider, model, path, before, selection, after, instruction, onChunk) => {
    const channel = new Channel<string>();
    channel.onmessage = onChunk;
    return invoke('inline_edit', {
      projectId,
      provider,
      model,
      path,
      before,
      selection,
      after,
      instruction,
      onChunk: channel,
    });
  },
  aiProviders: () => invoke('ai_providers'),
  aiProviderStatus: (id) => invoke('ai_provider_status', { id }),
  aiSignIn: (id) => invoke('ai_sign_in', { id }),
  aiSignOut: (id) => invoke('ai_sign_out', { id }),
  aiWarmUp: () => invoke('ai_warm_up'),
  copilotInstall: () => invoke('copilot_install'),
  copilotFinishSignIn: (command) => invoke('copilot_finish_sign_in', { command }),
  copilotComplete: (projectId, path, text, line, character, options) =>
    invoke('copilot_complete', { projectId, path, text, line, character, ...options }),
  copilotFeedback: (item, accepted) => invoke('copilot_feedback', { item, accepted }),
  pickVault: () => invoke('pick_vault'),
  projectMemory: (projectId, vault) => invoke('project_memory', { projectId, vault }),
  claudeMemories: () => invoke('claude_memories'),
  importClaudeMemories: (projectId, paths, remove) => invoke('import_claude_memories', { projectId, paths, remove }),
  limitFallbacks: (projectId, agent, account) => invoke('limit_fallbacks', { projectId, agent, account }),
  limitHandover: (projectId, folder, taskId, from) => invoke('limit_handover', { projectId, folder, taskId, from }),
  limitStops: () => invoke('limit_stops'),
  limitResume: (folder) => invoke('limit_resume', { folder }),
  limitResumeCancel: (folder) => invoke('limit_resume_cancel', { folder }),
  limitTakeReopens: () => invoke('limit_take_reopens'),
  sessionSubagents: (folder) => invoke('session_subagents', { folder }),
  subagentCounts: (folders) => invoke('subagent_counts', { folders }),
  subagentTranscript: (folder, id) => invoke('subagent_transcript', { folder, id }),
  watchSubagents: (folder) => invoke('watch_subagents', { folder }),
  unwatchSubagents: (folder) => invoke('unwatch_subagents', { folder }),
  popoutOpen: (label, title, spec) => invoke('popout_open', { label, title, spec }),
  popoutUpdate: (label, title, spec) => invoke('popout_update', { label, title, spec }),
  popoutSpec: (label) => invoke('popout_spec', { label }),
  popoutClose: (label) => invoke('popout_close', { label }),
  popoutFocus: (label) => invoke('popout_focus', { label }),
  readNote: (projectId, vault, path) => invoke('read_note', { projectId, vault, path }),
  writeNote: (projectId, vault, path, text) => invoke('write_note', { projectId, vault, path, text }),
  vaultNotes: (vault) => invoke('vault_notes', { vault }),
  readVaultNote: (vault, path) => invoke('read_vault_note', { vault, path }),
  vaultGraph: (vault) => invoke('vault_graph', { vault }),
  vaultSearch: (vault, query) => invoke('vault_search', { vault, query }),
  writeVaultNote: (vault, path, text) => invoke('write_vault_note', { vault, path, text }),
  openInEditor: (projectId, path) => invoke('open_in_editor', { projectId, path }),
  openWithDefault: (projectId, path) => invoke('open_with_default', { projectId, path }),
  openInTerminal: (projectId, path) => invoke('open_in_terminal', { projectId, path }),
  preferredEditor: () => invoke('preferred_editor'),
  clearProjectPath: (projectId) => invoke('clear_project_path', { projectId }),
  projectSkills: (projectId) => invoke('project_skills', { projectId }),
  searchSkills: (query) => invoke('search_skills', { query }),
  skillLeaderboard: (board) => invoke('skill_leaderboard', { board }),
  skillAudit: (source, skill) => invoke('skill_audit', { source, skill }),
  addSkill: (projectId, source, skill) => invoke('add_skill', { projectId, source, skill }),
  removeSkill: (projectId, skill) => invoke('remove_skill', { projectId, skill }),
  projectMcp: (projectId) => invoke('project_mcp', { projectId }),
  searchMcp: (query) => invoke('search_mcp', { query }),
  addMcp: (projectId, key, config) => invoke('add_mcp', { projectId, key, config }),
  removeMcp: (projectId, key) => invoke('remove_mcp', { projectId, key }),
  readFile: (projectId, path) => invoke('read_file', { projectId, path }),
  rereadFile: (projectId, path, known) => invoke('read_file', { projectId, path, known }),
  readImage: (projectId, path) => invoke('read_image', { projectId, path }),
  formatFile: (projectId, path, text) => invoke('format_file', { projectId, path, text }),
  lspStart: (projectId, path) => invoke('lsp_start', { projectId, path }),
  lspInstall: (language) => invoke('lsp_install', { language }),
  lspApplyEdit: (projectId, operations) => invoke('lsp_apply_edit', { projectId, operations }),
  workspaceSettings: (projectId) => invoke('workspace_settings', { projectId }),
  editorConfig: (projectId, path) => invoke('editor_config', { projectId, path }),
  scmStatus: (projectId) => invoke('scm_status', { projectId }),
  scmStage: (projectId, paths) => invoke('scm_stage', { projectId, paths }),
  scmUnstage: (projectId, paths) => invoke('scm_unstage', { projectId, paths }),
  scmDiscard: (projectId, paths) => invoke('scm_discard', { projectId, paths }),
  scmShow: (projectId, path, index) => invoke('scm_show', { projectId, path, index }),
  scmBase: (projectId, path) => invoke('scm_base', { projectId, path }),
  scmBlame: (projectId, path, line) => invoke('scm_blame', { projectId, path, line }),
  scmStageChanges: (projectId, path, changes, text, unstage) =>
    invoke('scm_stage_changes', { projectId, path, changes, text, unstage }),
  scmFileLog: (projectId, path) => invoke('scm_file_log', { projectId, path }),
  scmGraph: (projectId) => invoke('scm_graph', { projectId }),
  scmCommitFiles: (projectId, hash) => invoke('scm_commit_files', { projectId, hash }),
  scmShowAt: (projectId, path, rev) => invoke('scm_show_at', { projectId, path, rev }),
  scmMergeSides: (projectId, path) => invoke('scm_merge_sides', { projectId, path }),
  scmCommit: (projectId, message, amend, all) => invoke('scm_commit', { projectId, message, amend, all }),
  scmSync: (projectId, action) => invoke('scm_sync', { projectId, action }),
  scmBranches: (projectId) => invoke('scm_branches', { projectId }),
  scmCheckout: (projectId, name, create) => invoke('scm_checkout', { projectId, name, create }),
  writeFile: (projectId, path, text, encoding, eol) =>
    invoke('write_file', { projectId, path, text, encoding: encoding ?? null, eol: eol ?? null }),
  listFiles: (projectId) => invoke('list_files', { projectId }),
  chatProcesses: (id) => invoke('chat_processes', { id }),
  chatFile: (chatId, path) => invoke('chat_file', { chatId, path }),
  chatConfigure: (id, model, effort, mode) => invoke('chat_configure', { id, model, effort, mode }),
  chatStageFile: async (file) =>
    invoke('chat_stage_file', await file.arrayBuffer(), { headers: { name: encodeURIComponent(file.name) } }),
  machineName: () => invoke('machine_name'),
  searchText: (projectId, options) => invoke('search_text', { projectId, options }),
  createEntry: (projectId, dir, name, folder) => invoke('create_entry', { projectId, dir, name, folder }),
  renameEntry: (projectId, path, name) => invoke('rename_entry', { projectId, path, name }),
  duplicateEntry: (projectId, path) => invoke('duplicate_entry', { projectId, path }),
  pasteEntries: (projectId, paths, dir, cut) => invoke('paste_entries', { projectId, paths, dir, cut }),
  trashEntries: (projectId, paths) => invoke('trash_entries', { projectId, paths }),
  updateImports: (projectId, moves, apply) => invoke('update_imports', { projectId, moves, apply }),
  moveEntries: (projectId, moves) => invoke('move_entries', { projectId, moves }),
  projectScripts: (projectId) => invoke('project_scripts', { projectId }),
  importFolder: (projectId, dir, name) => invoke('import_folder', { projectId, dir, name }),
  importFile: (projectId, dir, name, bytes) =>
    invoke('import_file', bytes, {
      headers: {
        'x-project': encodeURIComponent(projectId),
        'x-dir': encodeURIComponent(dir),
        'x-name': encodeURIComponent(name),
      },
    }),
  lintFile: (projectId, path, types) => invoke('lint_file', { projectId, path, types }),
  lintProject: (projectId) => invoke('lint_project', { projectId }),
  settingsFile: () => invoke('settings_file'),
  setSetting: (key, value) => invoke('set_setting', { key, value }),
  setAppIcon: (png) => invoke('set_app_icon', { png }),
  iconBackgrounds: () => invoke('icon_backgrounds'),
  generateIconBackground: (prompt) => invoke('generate_icon_background', { prompt }),
  deleteIconBackground: (id) => invoke('delete_icon_background', { id }),
  openSettingsFile: () => invoke('open_settings_file'),
  keybindingsFile: () => invoke('keybindings_file'),
  openKeybindingsFile: () => invoke('open_keybindings_file'),
  saveKeybindings: (entries) => invoke('save_keybindings', { entries }),
  editorKeybindings: () => invoke('editor_keybindings'),
  snippets: (projectId) => invoke('snippets', { projectId }),
  openSnippets: () => invoke('open_snippets'),
  importSnippets: () => invoke('import_snippets'),
  customThemes: () => invoke('custom_themes'),
  installedThemes: () => invoke('installed_themes'),
  importTheme: (file, label, uiTheme) => invoke('import_theme', { file, label, uiTheme }),
  removeTheme: (id) => invoke('remove_theme', { id }),
  pickThemeFile: () => invoke('pick_theme_file'),
  testDiscover: (projectId, refresh) => invoke('test_discover', { projectId, refresh }),
  testRun: (projectId, runnerId, targets, onOutput) => {
    const channel = new Channel<string>();
    channel.onmessage = onOutput;
    return invoke('test_run', { projectId, runnerId, targets, onOutput: channel });
  },
  testStop: (projectId, runnerId) => invoke('test_stop', { projectId, runnerId }),
  dapConfigurations: (projectId, file) => invoke('dap_configurations', { projectId, file }),
  dapAdapters: () => invoke('dap_adapters'),
  dapInstall: (adapter, onProgress) => {
    const channel = new Channel<string>();
    channel.onmessage = onProgress;
    return invoke('dap_install', { adapter, onProgress: channel });
  },
  dapStart: (projectId, config, file, onMessage) => {
    const channel = new Channel<DapMessage>();
    channel.onmessage = onMessage;
    return invoke('dap_start', { projectId, config, file, onEvent: channel });
  },
  dapRequest: (session, command, args) => invoke('dap_request', { session, command, arguments: args }),
  dapStop: (session) => invoke('dap_stop', { session }),
  debugSource: (session, source) => invoke('debug_source', { session, source }),
  debugExceptionFilters: (projectId) => invoke('debug_exception_filters', { projectId }),
  debugSetExceptionFilters: (projectId, adapter, filters) =>
    invoke('debug_set_exception_filters', { projectId, adapter, filters }),
  debugProcesses: () => invoke('debug_processes'),
  testDebugConfig: (projectId, runnerId, target) => invoke('test_debug_config', { projectId, runnerId, target }),
  debugBreakpoints: (projectId) => invoke('debug_breakpoints', { projectId }),
  debugSetBreakpoints: (projectId, path, breakpoints) =>
    invoke('debug_set_breakpoints', { projectId, path, breakpoints }),
  syncSettings: () => invoke('sync_settings'),
  listFonts: () => invoke('list_fonts'),
  reduceTransparency: () => invoke('reduce_transparency'),
  homeChats: () => invoke('home_chats'),
  homeChatSave: (chat) => invoke('home_chat_save', { chat }),
  homeChatDelete: (id) => invoke('home_chat_delete', { id }),
  listBots: () => invoke('list_bots'),
  saveBot: (bot) => invoke('save_bot', { bot }),
  deleteBot: (botId) => invoke('delete_bot', { botId }),
  canDrawBotAvatar: () => invoke('can_draw_bot_avatar'),
  drawBotAvatar: (name, role) => invoke('draw_bot_avatar', { name, role }),
  saveProjectBot: (projectId, bot) => invoke('save_project_bot', { projectId, bot }),
  deleteProjectBot: (projectId, botId) => invoke('delete_project_bot', { projectId, botId }),
  addMember: (projectId, botId, runtime) => invoke('add_member', { projectId, botId, runtime }),
  saveMember: (projectId, member) => invoke('save_member', { projectId, member }),
  saveTeamChart: (projectId, chart) => invoke('save_team_chart', { projectId, chart }),
  deleteMember: (projectId, memberId) => invoke('delete_member', { projectId, memberId }),
  projectMessages: (projectId) => invoke('project_messages', { projectId }),
  sendMessage: (projectId, to, body, taskId) => invoke('send_message', { projectId, to, body, taskId }),
  readMessages: (projectId) => invoke('read_messages', { projectId }),
  memberMemory: (projectId, memberId) => invoke('member_memory', { projectId, memberId }),
  agentEvents: (projectId, memberId, limit) => invoke('agent_events', { projectId, memberId, limit }),
  inbox: () => invoke('inbox'),
  inboxSnooze: (id, until) => invoke('inbox_snooze', { id, until }),
  inboxWake: (id) => invoke('inbox_wake', { id }),
  inboxDismiss: (id) => invoke('inbox_dismiss', { id }),
  askReply: (id, reply) => invoke('asks_reply', { id, reply }),
  askSkip: (id, note) => invoke('asks_skip', { id, note }),
  inboxAlert: (count, title, body) => invoke('inbox_alert', { count, title, body }),
  ciStatus: () => invoke('ci_status'),
  ciRefresh: (url) => invoke('ci_refresh', { url }),
  pullView: (url) => invoke('pull_view', { url }),
  pullReview: (url, verdict, body) => invoke('pull_review', { url, verdict, body }),
  pullMerge: (url, method, options) => invoke('pull_merge', { url, method, options: options ?? null }),
  pullAutoMergeOff: (url) => invoke('pull_auto_merge_off', { url }),
  pullSetDraft: (url, draft) => invoke('pull_set_draft', { url, draft }),
  pullDeleteBranch: (url) => invoke('pull_delete_branch', { url }),
  pullFiles: (url) => invoke('pull_files', { url }),
  pullFileTexts: (url, file, baseSha, headSha) =>
    invoke('pull_file_texts', {
      url,
      path: file.path,
      previousPath: file.previousPath,
      status: file.status,
      baseSha,
      headSha,
    }),
  pullCommits: (url) => invoke('pull_commits', { url }),
  pullDiscussion: (url) => invoke('pull_discussion', { url }),
  pullComment: (url, body) => invoke('pull_comment', { url, body }),
  pullThreadStart: (url, place, body) => invoke('pull_thread_start', { url, place, body }),
  pullThreadReply: (url, threadId, body) => invoke('pull_thread_reply', { url, threadId, body }),
  pullThreadResolve: (url, threadId, resolved) => invoke('pull_thread_resolve', { url, threadId, resolved }),
  pullPipelines: (url) => invoke('pull_pipelines', { url }),
  pullJobLog: (url, jobId) => invoke('pull_job_log', { url, jobId }),
  pullPipelineAction: (url, pipelineId, action) => invoke('pull_pipeline_action', { url, pipelineId, action }),
  pullJobAction: (url, jobId, action) => invoke('pull_job_action', { url, jobId, action }),
  ciFixPlan: (url) => invoke('ci_fix_plan', { url }),
  ciFixSent: (url, sha) => invoke('ci_fix_sent', { url, sha }),
  ciFixRun: (url, prompt) => invoke('ci_fix_run', { url, prompt }),
  memberStates: () => invoke('member_states'),
  projectSessions: (projectId) => invoke('project_sessions', { projectId }),
  createSession: (projectId, session) => invoke('create_session', { projectId, ...session }),
  sessionAgent: (projectId, path, kind) => invoke('session_agent', { projectId, path, kind }),
  codexConversation: (cwd, since) => invoke('codex_conversation', { cwd, since }),
  openSession: (projectId, path, app) => invoke('open_session', { projectId, path, app }),
  removeSession: (projectId, path, deleteBranch) => invoke('remove_session', { projectId, path, deleteBranch }),
  addSessionRepo: (projectId, path, serviceId, base) =>
    invoke('add_session_repo', { projectId, path, serviceId, base }),
  removeSessionRepo: (projectId, path, member, deleteBranch) =>
    invoke('remove_session_repo', { projectId, path, member, deleteBranch }),
  importSessions: (projectId, paths) => invoke('import_sessions', { projectId, paths }),
  moveWorktreesIntoAva: (projectId) => invoke('move_worktrees_into_ava', { projectId }),
  renameSession: (projectId, path, name) => invoke('rename_session', { projectId, path, name }),
  sessionIsolation: (path) => invoke('session_isolation', { path }),
  setSessionGoal: (projectId, path, text, agent, maxTurns) =>
    invoke('set_session_goal', { projectId, path, text, agent, maxTurns }),
  clearSessionGoal: (projectId, path) => invoke('clear_session_goal', { projectId, path }),
  sessionGoalTurn: (projectId, path, said) => invoke('session_goal_turn', { projectId, path, said }),
  sessionAside: (projectId, path, question, agent) => invoke('session_aside', { projectId, path, question, agent }),
  sessionAsides: (path) => invoke('session_asides', { path }),
  mcpSharing: (projectId) => invoke('mcp_sharing', { projectId }),
  setMcpShared: (projectId, name, shared) => invoke('set_mcp_shared', { projectId, name, shared }),
  setWorkspace: (projectId, path) => invoke('set_workspace', { projectId, path }),
  addService: (projectId, name, repoUrl) => invoke('add_service', { projectId, name, repoUrl }),
  inspectService: (projectId, serviceId) => invoke('inspect_service', { projectId, serviceId }),
  splitService: (projectId, serviceId, paths) => invoke('split_service', { projectId, serviceId, paths }),
  updateService: (projectId, serviceId, name, repoUrl) =>
    invoke('update_service', { projectId, serviceId, name, repoUrl }),
  addServices: (projectId, services) => invoke('add_services', { projectId, services }),
  setServiceIcon: (projectId, serviceId, icon) => invoke('set_service_icon', { projectId, serviceId, icon }),
  removeService: (projectId, serviceId) => invoke('remove_service', { projectId, serviceId }),
  createTask: (projectId, task) => invoke('create_task', { projectId, task }),
  updateTask: (projectId, taskId, fields) => invoke('update_task', { projectId, taskId, fields }),
  moveTask: (projectId, taskId, status, beforeId) => invoke('move_task', { projectId, taskId, status, beforeId }),
  setWorkflow: (projectId, columns, moves) => invoke('set_workflow', { projectId, columns, moves }),
  setProperties: (projectId, properties) => invoke('set_properties', { projectId, properties }),
  setServiceProperties: (projectId, serviceId, values) =>
    invoke('set_service_properties', { projectId, serviceId, values }),
  setSprintsEnabled: (projectId, enabled) => invoke('set_sprints_enabled', { projectId, enabled }),
  saveSprint: (projectId, sprint) => invoke('save_sprint', { projectId, sprint }),
  startSprint: (projectId, sprintId) => invoke('start_sprint', { projectId, sprintId }),
  closeSprint: (projectId, sprintId, rollover) => invoke('close_sprint', { projectId, sprintId, rollover }),
  deleteSprint: (projectId, sprintId) => invoke('delete_sprint', { projectId, sprintId }),
  deleteTask: (projectId, taskId) => invoke('delete_task', { projectId, taskId }),
  addTaskComment: (projectId, taskId, body) => invoke('add_task_comment', { projectId, taskId, body }),
  deleteTaskComment: (projectId, taskId, commentId) => invoke('delete_task_comment', { projectId, taskId, commentId }),
  saveTaskView: (projectId, view) => invoke('save_task_view', { projectId, view }),
  deleteTaskView: (projectId, viewId) => invoke('delete_task_view', { projectId, viewId }),
  annotationsMessage: (annotations) => invoke('annotations_message', { annotations }),
  agentsOverview: () => invoke('agents_overview'),
  agentModels: (kind, refresh = false, projectId = null) => invoke('agent_models', { kind, refresh, projectId }),
  addAgentAccount: (kind, label) => invoke('agent_add_account', { kind, label }),
  agentSignIn: (accountId) => invoke('agent_sign_in', { accountId }),
  openAgent: (accountId, cwd) => invoke('agent_open', { accountId, cwd }),
  setActiveAgent: (kind, accountId) => invoke('agent_set_active', { kind, accountId }),
  removeAgentAccount: (accountId) => invoke('agent_remove_account', { accountId }),
  enableClaudeQuota: () => invoke('claude_quota_enable'),
  disableClaudeQuota: () => invoke('claude_quota_disable'),
  usageReport: (days) => invoke('usage_report', { days }),
  keepAwakeStatus: () => invoke('keep_awake_status'),
  setKeepAwake: (mode) => invoke('set_keep_awake', { mode }),
  macosPermissions: () => invoke('macos_permissions'),
  wslStatus: () => invoke('wsl_status'),
  wslDistros: () => invoke('wsl_distros'),
  openMacosPermission: (id) => invoke('open_macos_permission', { id }),
  cliUpdates: () => invoke('cli_updates'),
  cliUpdate: (kind) => invoke('cli_update', { kind }),
  resources: () => invoke('resources'),
  watchdogStatus: () => invoke('watchdog_status'),
  watchdogAdmit: (projectId, label) => invoke('watchdog_admit', { projectId, label }),
  watchdogStartAnyway: (ticket) => invoke('watchdog_start_anyway', { ticket }),
  watchdogCancel: (ticket) => invoke('watchdog_cancel', { ticket }),
  listRuns: (projectId) => invoke('list_runs', { projectId }),
  startRun: (projectId, taskId, title, spec) => invoke('start_run', { projectId, taskId, title, spec }),
  cancelRun: (id) => invoke('cancel_run', { id }),
  runTranscript: (id) => invoke('run_transcript', { id }),
  listDelegations: (projectId) => invoke('list_delegations', { projectId }),
  cancelDelegation: (id) => invoke('cancel_delegation', { id }),
  verifyDelegation: (id) => invoke('verify_delegation', { id }),
  approveDelegation: (id) => invoke('approve_delegation', { id }),
  listAutomations: (projectId) => invoke('list_automations', { projectId }),
  saveAutomation: (automation) => invoke('save_automation', { automation }),
  setAutomationEnabled: (id, enabled) => invoke('set_automation_enabled', { id, enabled }),
  deleteAutomation: (id) => invoke('delete_automation', { id }),
  runAutomationNow: (id, taskId) => invoke('run_automation_now', { id, taskId }),
  automationTemplates: () => invoke('automation_templates'),
  stopAgentProcess: (pid) => invoke('stop_agent_process', { pid }),
  listeningPorts: () => invoke('listening_ports'),
  designCanvasOpen: (projectId) => invoke('design_canvas_open', { projectId }),
  designCanvasApply: (projectId, root, label, changes) =>
    invoke('design_canvas_apply', { projectId, root, label, changes }),
  designCanvasUndo: (projectId, root) => invoke('design_canvas_undo', { projectId, root }),
  designCanvasRedo: (projectId, root) => invoke('design_canvas_redo', { projectId, root }),
  designCanvasRefresh: (projectId) => invoke('design_canvas_refresh', { projectId }),
  designCanvasHistory: (projectId) => invoke('design_canvas_history', { projectId }),
  designSourceFind: (projectId, root, picked) => invoke('design_source_find', { projectId, root, picked }),
  designSourceWrite: (projectId, root, { file, hash, start }, label, write) =>
    invoke('design_source_write', { projectId, root, file, hash, start, label, write }),
  designFrameAdd: (projectId, root, spec) => invoke('design_frame_add', { projectId, root, spec }),
  // The bytes go as the raw body; what they are, in headers (`design_media_save`).
  designMediaSave: (projectId, kind, bytes, meta) =>
    invoke('design_media_save', bytes, {
      headers: {
        project: encodeURIComponent(projectId),
        kind,
        frame: encodeURIComponent(meta.frame ?? ''),
        name: encodeURIComponent(meta.name ?? ''),
        root: encodeURIComponent(meta.root ?? ''),
      },
    }),
  designMediaUrl: (projectId, file) => invoke('design_media_url', { projectId, file }),
  designPickImage: (projectId) => invoke('design_pick_image', { projectId }),
  designAssetFromPath: (projectId, path) => invoke('design_asset_from_path', { projectId, path }),
  designExportPng: (bytes, name) => invoke('design_export_png', bytes, { headers: { name: encodeURIComponent(name) } }),
  designServerConfig: (projectId) => invoke('design_server_config', { projectId }),
  designServerSetConfig: (projectId, config) => invoke('design_server_set_config', { projectId, config }),
  designServerStart: (projectId) => invoke('design_server_start', { projectId }),
  designServerStop: (projectId) => invoke('design_server_stop', { projectId }),
  designServerStatus: (projectId) => invoke('design_server_status', { projectId }),
  designSharpness: (times) => invoke('design_sharpness', { times }),
  designCaptureDone: (requestId, png, error, width, height) =>
    invoke('design_capture_done', { requestId, png, error, width, height }),
  gitHubAccount: () => invoke('github_account'),
  gitHubCliStatus: () => invoke('github_cli_status'),
  railwayStatus: () => invoke('railway_status'),
  railwayProjects: () => invoke('railway_projects'),
  railwayOverview: (railwayProjectId) => invoke('railway_overview', { projectId: railwayProjectId }),
  railwayUsage: (railwayProjectId, environmentId) =>
    invoke('railway_usage', { projectId: railwayProjectId, environmentId }),
  railwayEnvironment: (railwayProjectId, environmentId) =>
    invoke('railway_environment', { projectId: railwayProjectId, environmentId }),
  railwayDeployments: (railwayProjectId, environmentId, serviceId, after) =>
    invoke('railway_deployments', { projectId: railwayProjectId, environmentId, serviceId, after }),
  railwayLogs: (railwayProjectId, deploymentId, kind, since) =>
    invoke('railway_logs', { projectId: railwayProjectId, deploymentId, kind, since }),
  railwayServiceMetrics: (railwayProjectId, environmentId, serviceId) =>
    invoke('railway_service_metrics', { projectId: railwayProjectId, environmentId, serviceId }),
  railwayDeploymentAction: (railwayProjectId, deploymentId, action) =>
    invoke('railway_deployment_action', { projectId: railwayProjectId, deploymentId, action }),
  setRailwayProject: (projectId, railwayProjectId) => invoke('set_railway_project', { projectId, railwayProjectId }),
  cloudflareConnected: (projectId) => invoke('cloudflare_connected', { projectId }),
  cloudflareZones: (projectId) => invoke('cloudflare_zones', { projectId }),
  setCloudflareZone: (projectId, zoneId) => invoke('set_cloudflare_zone', { projectId, zoneId }),
  cloudflareZone: (projectId, zoneId) => invoke('cloudflare_zone', { projectId, zoneId }),
  cloudflareAnalytics: (projectId, zoneId, days) => invoke('cloudflare_analytics', { projectId, zoneId, days }),
  cloudflareSetSetting: (projectId, zoneId, setting, value) =>
    invoke('cloudflare_set_setting', { projectId, zoneId, setting, value }),
  cloudflarePurge: (projectId, zoneId, urls) => invoke('cloudflare_purge', { projectId, zoneId, urls }),
  cloudflareDns: (projectId, zoneId) => invoke('cloudflare_dns', { projectId, zoneId }),
  cloudflareDnsSave: (projectId, zoneId, record) => invoke('cloudflare_dns_save', { projectId, zoneId, record }),
  cloudflareDnsDelete: (projectId, zoneId, recordId) =>
    invoke('cloudflare_dns_delete', { projectId, zoneId, recordId }),
  cloudflareBuckets: (projectId, accountId) => invoke('cloudflare_buckets', { projectId, accountId }),
  cloudflareBucketCreate: (projectId, accountId, name, location) =>
    invoke('cloudflare_bucket_create', { projectId, accountId, name, location }),
  cloudflareBucketUrl: (projectId, accountId, bucket) =>
    invoke('cloudflare_bucket_url', { projectId, accountId, bucket }),
  cloudflareObjects: (projectId, accountId, bucket, prefix, cursor) =>
    invoke('cloudflare_objects', { projectId, accountId, bucket, prefix, cursor }),
  cloudflareObjectUpload: (projectId, accountId, bucket, key, data, contentType) =>
    invoke('cloudflare_object_upload', { projectId, accountId, bucket, key, data, contentType }),
  cloudflareObjectDownload: (projectId, accountId, bucket, key) =>
    invoke('cloudflare_object_download', { projectId, accountId, bucket, key }),
  cloudflareObjectDelete: (projectId, accountId, bucket, key) =>
    invoke('cloudflare_object_delete', { projectId, accountId, bucket, key }),
  cloudflareWorkers: (projectId, accountId, zoneId, zoneName) =>
    invoke('cloudflare_workers', { projectId, accountId, zoneId, zoneName }),
  integrationsGlobal: () => invoke('integrations_global'),
  integrationConnect: (projectId, id, keys) => invoke('integration_connect', { projectId, id, keys }),
  integrationDisconnect: (projectId, id) => invoke('integration_disconnect', { projectId, id }),
  integrationsCatalog: () => invoke('integrations_catalog'),
  integrationsResolved: (projectId) => invoke('integrations_resolved', { projectId }),
  integrationReveal: (projectId, id, key) => invoke('integration_reveal', { projectId, id, key }),
  integrationServers: (projectId) => invoke('integration_servers', { projectId }),
  integrationServerAdd: (projectId, id, replace) => invoke('integration_server_add', { projectId, id, replace }),
  integrationServerRemove: (projectId, id) => invoke('integration_server_remove', { projectId, id }),
  integrationDismiss: (projectId, id) => invoke('integration_dismiss', { projectId, id }),
  connectGitHub: () => invoke('github_connect'),
  disconnectGitHub: () => invoke('github_disconnect'),
  gitHubRepos: () => invoke('github_repos'),
  gitHubOwners: () => invoke('github_owners'),
  gitHubOwnerRepos: (login) => invoke('github_owner_repos', { login }),
  gitLabAccounts: () => invoke('gitlab_accounts'),
  gitLabCliStatus: () => invoke('gitlab_cli_status'),
  connectGitLab: (host) => invoke('gitlab_connect', { host }),
  disconnectGitLab: (host) => invoke('gitlab_disconnect', { host }),
  gitLabRepos: (host) => invoke('gitlab_repos', { host }),
  gitLabGroups: (host) => invoke('gitlab_groups', { host }),
  gitLabGroupRepos: (host, group) => invoke('gitlab_group_repos', { host, group }),
  linkProjectOrg: (projectId, login, provider, host) =>
    invoke('link_project_org', { projectId, login, provider: provider ?? null, host: host ?? null }),
  dismissOrgRepos: (projectId, names) => invoke('dismiss_org_repos', { projectId, names }),
  setRepoFocus: (projectId, serviceId) => invoke('set_repo_focus', { projectId, serviceId }),
  locateServiceFolders: (projectId) => invoke('locate_service_folders', { projectId }),
  cloneService: (projectId, serviceId) => invoke('clone_service', { projectId, serviceId }),
  folderPlan: (projectId) => invoke('folder_plan', { projectId }),
  setProjectFolder: (projectId, path) => invoke('set_project_folder', { projectId, path }),
  pickFolder: (start) => invoke('pick_folder', { start }),
  gitHubProfile: () => invoke('github_profile'),
  gitLabProfile: (host) => invoke('gitlab_profile', { host: host ?? null }),
  profile: () => invoke('profile'),
  saveProfile: (profile) => invoke('save_profile', { profile }),
  homeLayout: () => invoke('home_layout'),
  saveHomeLayout: (layout) => invoke('save_home_layout', { layout }),
  pageTemplates: () => invoke('page_templates'),
  pageTemplate: (template) => invoke('page_template', { template }),
  projectPages: (projectId) => invoke('project_pages', { projectId }),
  createProjectPage: (projectId, title, template) => invoke('create_project_page', { projectId, title, template }),
  saveProjectPage: (projectId, page) => invoke('save_project_page', { projectId, page }),
  deleteProjectPage: (projectId, slug) => invoke('delete_project_page', { projectId, slug }),
  grafanaPreview: (projectId, json, mapping) => invoke('grafana_preview', { projectId, json, mapping }),
  importGrafanaPage: (projectId, json, title, mapping, update) =>
    invoke('import_grafana_page', { projectId, json, title, mapping, update }),
  pageMonitoringYaml: (projectId, slug) => invoke('page_monitoring_yaml', { projectId, slug }),
  saveDataSource: (projectId, source, secret) => invoke('save_data_source', { projectId, source, secret }),
  removeDataSource: (projectId, sourceId) => invoke('remove_data_source', { projectId, sourceId }),
  testDataSource: (projectId, sourceId) => invoke('test_data_source', { projectId, sourceId }),
  grafanaDatasources: (projectId, sourceId) => invoke('grafana_datasources', { projectId, sourceId }),
  metricsQuery: (projectId, queries, range, instant, points, variables) =>
    invoke('metrics_query', { projectId, queries, range, instant, points, variables }),
  metricsVariableOptions: (projectId, run, query, regex, variables, range) =>
    invoke('metrics_variable_options', {
      projectId,
      source: run.source,
      grafana: run.grafana,
      dsType: run.dsType,
      query,
      regex,
      variables,
      range,
    }),
  linkIcon: (url) => invoke('link_icon', { url }),
  linkPreview: (url) => invoke('link_preview', { url }),
  geocode: (place) => invoke('geocode', { place }),
  logUiError: (message) => invoke('log_ui_error', { message }),
};

/** The Rust backend in the app; an in-memory stand-in in a plain browser (`pnpm dev:web`), for UI work only. */
export const api: Backend = isTauri() ? tauriBackend : browserBackend;

/** Writes a UI error to AVA's log file, without waiting and without ever throwing: reporting must not break more. */
export function logUiError(message: string): void {
  try {
    api.logUiError(message).catch(() => {});
  } catch {
    // Nothing to do: the error was already shown in the console.
  }
}

/**
 * A `.catch` for a failure worth a line in AVA's log but not the user's attention, which then goes on with
 * `fallback`: `.catch(logFailure('Couldn’t read the fonts', []))`.
 */
export function logFailure(what: string): (error: unknown) => undefined;
export function logFailure<T>(what: string, fallback: T): (error: unknown) => T;
export function logFailure<T>(what: string, fallback?: T): (error: unknown) => T | undefined {
  return (error) => {
    logUiError(`${what}: ${errorMessage(error)}`);
    return fallback;
  };
}

/** Tauri commands reject with the backend's message as a string. */
export function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return 'Something went wrong.';
}
