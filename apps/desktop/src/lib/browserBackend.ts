import catalogJson from '../../src-tauri/src/integrations/catalog.json';
/*
 * In-memory backend for `pnpm dev:web`: lets the UI run in a browser without Tauri, for fast UI iteration and
 * screenshots. Sample data, not persisted. The real rules (validation, URL parsing, GitHub calls) live in Rust.
 */
import {
  AGENT_NAMES,
  type AgentKind,
  type AiProvider,
  type AppRelease,
  type Ask,
  type AskAnswer,
  type DataSource,
  type DataSourceKind,
  type GrafanaDatasource,
  type AskReply,
  type BoardAccess,
  type McpHit,
  type MoveReport,
  type VaultGraph,
  type VaultHit,
  type McpServer,
  type AgentsOverview,
  type RepoOverview,
  type RepoSummary,
  type ProfileReadme,
  type Audit,
  type LockedSkill,
  type SkillHit,
  type Manifest,
  type Service,
  type KeepAwakeStatus,
  type MacosPermission,
  type WslStatus,
  type WslDistros,
  type Port,
  type Backend,
  type GitHubAccount,
  type GitHubProfile,
  type HomeLayout,
  type GitHubOwner,
  type GitHubRepo,
  type GitHubRepoCard,
  type GitLabAccount,
  type LinkPreview,
  type Profile,
  MAX_TASK_DEPTH,
  type IconBackground,
  type Project,
  type ProjectIntegration,
  type IntegrationServer,
  type ResolvedIntegration,
  type Repo,
  type ServiceRelease,
  type Session,
  type SettingsFile,
  type VsCodeTheme,
  type Task,
  type TaskFields,
  type TaskActivity,
  type RailEntry,
  type Scm,
  type Bot,
  type BotInput,
  type TeamMessage,
  type ClaudeMemory,
  type Inbox,
  type InboxItem,
  type LimitFallback,
  type LimitStop,
  type ProjectMemories,
  type Companion,
  type PendingJoin,
  type SharedState,
  type HomeChat,
  type WatchdogLevel,
  type WatchdogStatus,
  type WatchdogWaiting,
  type Automation,
  type AutomationRecord,
  type PullCi,
  type PullView,
  type PullComment,
  type CiCheck,
  type PullDiscussion,
  type Pipeline,
  type PipelineJob,
  type Run,
  type Delegation,
  DELEGATIONS_CHANGED,
  type Isolation,
  type SessionGoal,
  type SessionSubagents,
  type WorkflowColumn,
  type Property,
  type PropertyOption,
  type ProjectPage,
} from './api';
import { questionnaireRefusal, skipNote } from './asks';
import { defaultSpec, isScheduled, nextAfter, parseTemplate } from './automations';
import { avaServersFor } from './avaMcp';
import { delegationStats } from './delegationItems';
import { sampleHomeChats } from './demoHomeChat';
import { BrowserCanvases, BrowserMedia, browserDesignEvents, demoServer, stoppedServer } from './design/browserCanvas';
import { reviewRefusal, sameFolder } from './design/reviewAsk';
import type { Canvas, DesignServerConfig, ServerStatus } from './design/types';
import { pickGrafanaUids } from './grafanaImport';
import { CATEGORIES, type CatalogIntegration } from './integrations';
import { applyTextEdits } from './lspProtocol';
import { queueRun } from './memberRuns';
import { managerLine, withoutNode } from './orgChart';
import { PAGE_TEMPLATES, freeSlug, templatePage } from './pageTemplates';
import { newBlock } from './profile';
import { knownValues } from './properties';
import { pullLabel } from './pulls';
import { SAMPLE_DRAWN_AVATAR } from './sampleAvatar';
import { SAMPLE_ZONES, sampleCloudflare, sampleZoneFor } from './sampleCloudflare';
import {
  HOME,
  ICONS,
  SESSIONS,
  sampleAgents,
  sampleAutomations,
  sampleRuns,
  sampleTranscript,
  sampleInbox,
  samplePulls,
  samplePullCommits,
  samplePullDiscussion,
  samplePullFiles,
  samplePullFileTexts,
  samplePullView,
  SAMPLE_CI_LOG,
  sampleRailwayUsage,
  sampleFiles,
  sampleAvaProject,
  sampleCanvas,
  SAMPLE_DESIGN_PROJECT,
  sampleFolderOfRepos,
  samplePages,
  sampleProjects,
  sampleSessions,
  sampleTexts,
} from './sampleData';
import { sampleDebug } from './sampleDebug';
import { sampleDelegations } from './sampleDelegations';
import {
  SAMPLE_EDITOR_KEYBINDINGS,
  SAMPLE_IMPORTED_SNIPPETS,
  SAMPLE_INSTALLED_THEMES,
  SAMPLE_SNIPPETS,
  SAMPLE_TEST_FILES,
  sampleImportedTheme,
  sampleTestRun,
  sampleTestRunners,
} from './sampleEditor';
import {
  sampleBase,
  sampleBlame,
  sampleCommitFiles,
  sampleFileLog,
  sampleGraph as sampleCommitGraph,
  sampleMergeSides,
  sampleShow,
  sampleShowAt,
  sampleStage,
} from './sampleGit';
import { asYaml, sampleGrafanaImport, sampleMetrics } from './sampleMetrics';
import { sampleProblems } from './sampleProblems';
import {
  sampleRailway,
  sampleRailwayCanvas,
  sampleRailwayDeployments,
  sampleRailwayLogs,
  sampleRailwayMetrics,
} from './sampleRailway';
import { sampleVariableOptions } from './sampleSql';
import { SAMPLE_E2E_MORE, sampleSubagents } from './sampleSubagents';
import { joinGlobals, sampleBots, sampleEvents, sampleMessages, withTeams } from './sampleWorkforce';
import { markWorking } from './sessionActivity';
import { closedIn, sprintProblem } from './sprints';
import {
  CATEGORIES as COLUMN_KINDS,
  DEFAULT_WORKFLOW,
  columnId,
  columnOf,
  firstOf,
  isDone,
  pointsOf,
  pullsOfTask,
  staffed,
  today,
} from './tasks';
import { deriveStates } from './workforce';

const none = {
  inlineCompletion: false,
  fillInMiddle: false,
  cycling: false,
  inlineEditing: false,
  streaming: false,
  multiFileEditing: false,
  chat: false,
  codeActions: false,
};

/** The providers as `ai.rs` lists them. */
const sampleAiProviders: AiProvider[] = [
  {
    id: 'cursor',
    name: 'Cursor',
    capabilities: { ...none, inlineEditing: true, streaming: true },
    detail:
      "Inline edit through Cursor's official CLI, on your Cursor plan. Cursor has no public API for its Tab completion, so AVA can't offer it.",
    sends: 'Inline edit sends your instruction and the code around the cursor to Cursor.',
  },
  {
    id: 'github-copilot',
    name: 'GitHub Copilot',
    capabilities: {
      ...none,
      inlineCompletion: true,
      fillInMiddle: true,
      cycling: true,
      inlineEditing: true,
      streaming: true,
    },
    detail: "Tab completion and inline edit through GitHub's official Copilot language server.",
    sends: 'Tab completion sends the open file to GitHub. Inline edit sends the code around the cursor.',
  },
  {
    id: 'claude',
    name: 'Claude Code',
    capabilities: { ...none, inlineEditing: true },
    detail: 'Inline edit through Claude Code, with the account chosen in Agents.',
    sends: 'Inline edit sends the code around the cursor to Anthropic.',
  },
  {
    id: 'codex',
    name: 'Codex',
    capabilities: { ...none, inlineEditing: true },
    detail: 'Inline edit through Codex, with the account chosen in Agents.',
    sends: 'Inline edit sends the code around the cursor to OpenAI.',
  },
  {
    id: 'ollama',
    name: 'Ollama',
    capabilities: { ...none, inlineCompletion: true, fillInMiddle: true },
    detail: 'A model running on your Mac with Ollama. Tab completion only, free and private.',
    sends: 'Nothing leaves the Mac.',
  },
];

const hour = 3_600_000;
const day = 24 * hour;

/** A stand-in favicon: the real backend fetches the website's. */
const sampleIcon = ICONS.store;

let rail: RailEntry[] = [];
/** Dictation on the sample Mac: whisper.cpp and the base model come with Set up. */
const sampleStt = { program: false, base: false };

/** As the backend keeps it: each project once, folders of two or more. */
/** Sample notes of the memory vault, by path: a small linked vault for Halden. */
const sampleNotes: Record<string, string> = {
  'shared/MEMORY.md':
    '# Shared memory — index\n\n## Conventions\n\n- [[shared/conventions/writing-in-the-vault]] — one fact per file, append-only journals\n- [[language-and-tone]] — English, plain, no emojis\n\n## Decisions\n\n- [[ADR-0001-obsidian-vault-as-shared-memory]] — why the vault\n\n## References\n\n- [[ava-environment]] — where agents run #infra',
  'shared/conventions/writing-in-the-vault.md':
    '# Writing in the vault\n\nOne fact per file. Link with [[shared/MEMORY]] so every agent finds it. Journals are append-only. #convention',
  'shared/conventions/language-and-tone.md':
    '# Language and tone\n\nEnglish, plain sentences. See [[writing-in-the-vault]]. #convention',
  'shared/decisions/ADR-0001-obsidian-vault-as-shared-memory.md':
    '# ADR-0001: an Obsidian vault as shared memory\n\nEvery agent reads and writes the same Markdown files, linked with [[shared/MEMORY]]. The nightly consolidation sorts the [[inbox/2026-12-09-claude-code-release-day]]. #decision',
  'shared/references/ava-environment.md':
    '# AVA environment\n\nAgents run in AVA terminals with `AVA_PROJECT_ID` set; the boards are an MCP server. Home’s chat runs the user’s own agent across every board. #infra',
  'projects/halden-store/MEMORY.md':
    '# Halden Store — project index\n\n## Goal and status\n\n- [[projects/halden-store/notes/stripe-elements]] — Stripe Elements over Checkout\n- [[checkout-flow]] — the three steps\n- [[inventory-sync]] — nightly stock from the warehouse\n- [[shipping-rates]] — carrier tables\n- [[launch-checklist]] — what blocks the Friday release\n\nConventions: [[shared/MEMORY]].',
  'projects/halden-store/notes/stripe-elements.md':
    '# Stripe Elements\n\nWe pay with Stripe Elements, not hosted Checkout: the form stays on our page so [[checkout-flow]] keeps its layout. Cards only for now. #payments #decision',
  'projects/halden-store/notes/checkout-flow.md':
    '# Checkout flow\n\nCart, address, payment ([[stripe-elements]]). Shipping prices come from [[shipping-rates]]. Stock is checked against [[inventory-sync]] before the last step. #payments',
  'projects/halden-store/notes/inventory-sync.md':
    '# Inventory sync\n\nThe warehouse exports stock at 02:00; a job imports it. A sold-out item hides its button. Related: [[checkout-flow]]. #ops',
  'projects/halden-store/notes/shipping-rates.md':
    '# Shipping rates\n\nThree carriers, tables by weight. Free above 80 EUR. Used by [[checkout-flow]]. #ops',
  'projects/halden-store/notes/launch-checklist.md':
    '# Launch checklist\n\n- [ ] [[stripe-elements]] live keys\n- [ ] [[inventory-sync]] first run\n- [ ] [[shipping-rates]] reviewed\n\nReleases go out on Fridays, see [[release-process]]. #release',
  'projects/halden-store/log/2026-12-09.md':
    '# 2026-12-09\n\n- 09:12 [claude-code] Moved the payment form to [[stripe-elements]].\n- 10:40 [curator] index: Stripe Elements decision',
  'projects/tidewater/MEMORY.md':
    '# Tidewater — project index\n\n- [[tidewater-booking]] — the booking engine\n\nConventions: [[shared/MEMORY]].',
  'projects/tidewater/notes/tidewater-booking.md':
    '# Booking engine\n\nSlots are held for ten minutes. Payments reuse the pattern of [[stripe-elements]]. #payments',
  'journal/2026-12-09.md':
    '# 2026-12-09\n\n- 03:04 [curator] consolidated [[inbox/2026-12-09-claude-code-release-day]] into [[projects/halden-store/MEMORY]].',
  'inbox/2026-12-09-claude-code-release-day.md':
    '# Release day\n\nProposal: ship [[launch-checklist]] items before Friday. #release',
  'research/multi-agent-memory-obsidian.md':
    '# Multi-agent memory\n\nNotes on agents sharing an Obsidian vault. Leads to [[ADR-0001-obsidian-vault-as-shared-memory]]. #research',
  'Home.md': '# Halden vault\n\n[[shared/MEMORY]] · [[projects/halden-store/MEMORY]] · [[projects/tidewater/MEMORY]]',
  'AGENTS.md': '# How agents use this vault\n\nStart from [[shared/MEMORY]], then your project index.',
};

function sampleNote(path: string): string {
  return sampleNotes[path] ?? `# ${path.split('/').pop()?.replace(/\.md$/, '')}\n\nOne fact, decision or lesson.`;
}

/** The demo vault's links, read as the Rust backend does: path or name, `|alias` and `#heading` taken off. */
function sampleGraph(): VaultGraph {
  const paths = Object.keys(sampleNotes).sort();
  const stem = (p: string) => p.split('/').pop()?.replace(/\.md$/, '').toLowerCase() ?? p;
  const find = (target: string) => {
    const wanted = `${target.replace(/\.md$/, '')}.md`;
    if (paths.includes(wanted)) return wanted;
    return paths.filter((p) => stem(p) === stem(wanted)).sort((a, b) => a.length - b.length)[0];
  };
  const edges: VaultGraph['edges'] = [];
  const nodes = paths.map((path) => {
    const text = sampleNote(path);
    for (const m of text.matchAll(/\[\[([^\]|#]+)/g)) {
      const to = find((m[1] ?? '').trim());
      if (to && to !== path && !edges.some((e) => e.from === path && e.to === to)) edges.push({ from: path, to });
    }
    return {
      path,
      title: path.split('/').pop()?.replace(/\.md$/, '') ?? path,
      project: /^projects\/([^/]+)\//.exec(path)?.[1] ?? null,
      tags: [...new Set([...text.matchAll(/(?:^|\s)#([a-z][\w/-]*)/g)].map((m) => m[1] ?? ''))],
    };
  });
  return { nodes, edges };
}

function railOf(entries: RailEntry[]): RailEntry[] {
  const seen = new Set<string>();
  const keep = (id: string) => projects.some((p) => p.id === id) && !seen.has(id) && Boolean(seen.add(id));
  const out: RailEntry[] = [];
  for (const e of entries) {
    if (e.kind === 'project') {
      if (keep(e.id)) out.push(e);
      continue;
    }
    const inside = e.projects.filter(keep);
    if (inside.length === 1 && inside[0]) out.push({ kind: 'project', id: inside[0] });
    else if (inside.length > 1) out.push({ ...e, projects: inside });
  }
  for (const p of projects) if (!seen.has(p.id)) out.push({ kind: 'project', id: p.id });
  return structuredClone(out);
}

let sampleBackgrounds: IconBackground[] = [];

// AVA Code's own project joins the demo only when asked for: the website's clip on how AVA builds itself.
let projects: Project[] = withTeams([
  ...sampleProjects(),
  ...(localStorage.getItem('ava.sample.dogfood') === '1' ? [sampleAvaProject()] : []),
]);
let bots: Bot[] = sampleBots();
let messages: TeamMessage[] = sampleMessages();
const events = sampleEvents();

// The CI loop's pull requests: one running, one passing in review, one failing.
const pulls: PullCi[] = samplePulls();

// The pull requests opened in AVA, as reviewed and merged in this preview.
/** The demo Grafana's data sources, as `grafanaDatasources` lists them and an import maps to them. */
const SAMPLE_GRAFANA_DATASOURCES: GrafanaDatasource[] = [
  { uid: 'P3A1F0C9D2E5B7A41', name: 'orders-db', type: 'grafana-postgresql-datasource', isDefault: false },
  { uid: 'prometheus-prod', name: 'Prometheus', type: 'prometheus', isDefault: true },
  { uid: 'loki-prod', name: 'Loki', type: 'loki', isDefault: false },
];

const pullViews = new Map<string, PullView>();
function pullView(url: string): PullView {
  const known = samplePullView(url);
  if (!known) throw new Error('This is not a GitHub pull request or GitLab merge request link.');
  const pull = pullViews.get(known.url) ?? known;
  pullViews.set(known.url, pull);
  return pull;
}

// The threads and comments of the pull requests opened in this preview, as written in it.
const pullDiscussions = new Map<string, PullDiscussion>();
function discussionOf(url: string): PullDiscussion {
  const pull = pullView(url);
  const known = pullDiscussions.get(pull.url) ?? samplePullDiscussion(pull);
  pullDiscussions.set(pull.url, known);
  return known;
}

function myComment(pull: PullView, body: string): PullComment {
  return {
    id: crypto.randomUUID(),
    author: pull.viewer,
    avatar: null,
    body: body.trim(),
    createdAt: new Date().toISOString(),
    mine: true,
    review: null,
  };
}

// The pipelines of the pull requests, as their checks in the CI loop say, retried and cancelled in this preview.
const pipelineRuns = new Map<string, Pipeline[]>();
function pipelinesOf(url: string): Pipeline[] {
  const pull = pullView(url);
  const known = pipelineRuns.get(pull.url);
  if (known) return known;
  const ci = pulls.find((p) => p.url === pull.url);
  const gitlab = pull.provider === 'gitlab';
  const jobOf = (check: CiCheck, i: number): PipelineJob => {
    const id = /\/(?:job|jobs)\/(\d+)/.exec(check.url ?? '')?.[1] ?? String(9000 + i);
    const status = {
      passing: 'success',
      failing: gitlab ? 'failed' : 'failure',
      pending: gitlab ? 'running' : 'in_progress',
      skipped: gitlab ? 'manual' : 'skipped',
      none: 'created',
    }[check.state];
    return {
      id,
      name: check.name,
      stage: gitlab ? check.workflow : null,
      state: check.state,
      status,
      url: check.url,
      startedAt: check.startedAt,
      completedAt: check.completedAt,
      canRetry: check.state === 'passing' || check.state === 'failing',
      canCancel: gitlab && check.state === 'pending',
      canPlay: gitlab && check.state === 'skipped',
    };
  };
  const checks = (ci?.checks ?? []).filter((c) => gitlab || c.workflow);
  const run = (name: string, id: string, list: CiCheck[]): Pipeline => {
    const jobs = list.map(jobOf);
    let state: 'failing' | 'pending' | 'passing' = 'passing';
    if (jobs.some((j) => j.state === 'failing')) state = 'failing';
    else if (jobs.some((j) => j.state === 'pending')) state = 'pending';
    return {
      id,
      name,
      state,
      status: { failing: gitlab ? 'failed' : 'failure', pending: 'running', passing: 'success' }[state],
      url: gitlab
        ? `${pull.url.replace(/\/-\/merge_requests\/.*/, '')}/-/pipelines/${id}`
        : `https://github.com/${pull.owner}/${pull.repo}/actions/runs/${id}`,
      createdAt: list[0]?.startedAt ?? new Date(Date.now() - 3_600_000).toISOString(),
      event: gitlab ? 'merge_request_event' : 'pull_request',
      jobs,
      canRetry: state !== 'pending',
      canCancel: state === 'pending',
    };
  };
  const list = gitlab
    ? [run(`Pipeline #${18_400 + pull.number}`, String(18_400 + pull.number), checks)]
    : [...new Set(checks.map((c) => c.workflow ?? 'CI'))].map((workflow) =>
        run(
          workflow,
          /\/runs\/(\d+)/.exec(checks.find((c) => c.workflow === workflow)?.url ?? '')?.[1] ?? '1',
          checks.filter((c) => c.workflow === workflow),
        ),
      );
  pipelineRuns.set(pull.url, list);
  return list;
}

/** A job's log in this preview: the steps it ran, the failure at the end of a failing one. */
function sampleJobLog(pull: PullView, job: PipelineJob): string {
  const lines = [
    `Running ${job.name} on ${pull.head}`,
    pull.provider === 'gitlab' ? 'Using docker image golang:1.23 ...' : 'Run actions/checkout@v4',
    'Restoring cache ... done',
    pull.provider === 'gitlab' ? '$ go test ./...' : '$ pnpm install --frozen-lockfile',
    ...(pull.provider === 'gitlab'
      ? [
          'ok  \tgithub.com/halden/email-worker/internal/receipt\t0.412s',
          'ok  \tgithub.com/halden/email-worker/internal/mjml\t0.128s',
        ]
      : ['Packages: +812', 'Done in 14.2s', `$ pnpm ${job.name}`]),
  ];
  if (job.state === 'failing') {
    lines.push(
      ' FAIL  src/refunds/partial.test.ts > partial refund > caps the amount at what was paid',
      'AssertionError: expected 12000 to be 9900',
      ' ❯ src/refunds/partial.test.ts:41:28',
      'Error: Process completed with exit code 1.',
    );
  } else if (job.state === 'pending') {
    lines.push('…');
  } else {
    lines.push('Job succeeded');
  }
  return lines.join('\n');
}

/** The request Fix it sends, as ci.rs writes it. */
function sampleFixPrompt(pull: PullCi): string {
  const project = projects.find((p) => p.id === pull.projectId);
  const task = project?.tasks.find((t) => t.id === pull.taskId);
  const key = task?.number && project?.key ? `${project.key}-${task.number}` : null;
  const failing = pull.checks.filter((c) => c.state === 'failing');
  return [
    `CI failed on ${pull.url} (${pullLabel(pull)} “${pull.title}”, branch \`${pull.branch}\`, commit ${pull.headSha.slice(0, 7)}).`,
    '',
    'Failing checks:',
    ...failing.map((c) => `- ${c.workflow ? `${c.workflow} / ` : ''}${c.name}: ${c.url ?? ''}`),
    '',
    'The log of `CI / test`, its failing step’s last lines:',
    '',
    '```text',
    SAMPLE_CI_LOG,
    '```',
    '',
    key
      ? `Fix it, push, and report on the task ${key} (a comment through the boards' MCP server).`
      : 'Fix it, push, and say what was wrong.',
  ].join('\n');
}

// Claude Code's auto-memory for Halden's folders, from before the vault was the agents' only memory: what the Memory
// view offers to move (memory_import.rs).
const CLAUDE_HOME = '/Users/jules/.claude/projects';
const claudeMemory = (folder: string, name: string, description: string, kind: string): ClaudeMemory => ({
  path: `${CLAUDE_HOME}/${folder.replace(/[^A-Za-z0-9]/g, '-')}/memory/${name}`,
  name,
  description,
  kind,
  personal: kind === 'user' || kind === 'feedback',
  folder,
});
let claudeMemories: ProjectMemories[] = [
  {
    projectId: 'sample-checkout',
    projectName: 'Halden Store',
    target: 'projects/halden-store/notes',
    files: [
      claudeMemory(
        '/Users/jules/Developer/halden-store',
        'stripe-webhooks.md',
        'Webhooks verify against the raw body: no JSON middleware on /webhooks/stripe',
        'project',
      ),
      claudeMemory(
        '/Users/jules/Developer/halden-store',
        'staging-deploys.md',
        'Staging deploys from main on Railway; preview apps per pull request',
        'reference',
      ),
      claudeMemory(
        '/Users/jules/Developer/halden-store',
        'tax-rounding.md',
        'Round tax per line, then sum: the finance export expects it',
        'project',
      ),
      claudeMemory(
        '/Users/jules/ava/sessions/halden-store/partial-refunds',
        'refund-roles.md',
        'refunds:write is granted in Stripe by Jules only',
        'project',
      ),
      claudeMemory(
        '/Users/jules/Developer/halden-store',
        'jules-review-style.md',
        'Jules reads diffs file by file and wants a one-line summary first',
        'feedback',
      ),
      claudeMemory(
        '/Users/jules/Developer/halden-store',
        'jules.md',
        'Product lead at Halden; writes specs in English, talks in French',
        'user',
      ),
    ],
  },
];

/** The next time the clock says `hour` here. */
function nextHour(hour: number): number {
  const at = new Date();
  at.setHours(hour, 0, 0, 0);
  if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1);
  return at.getTime();
}

/** The agent of the idempotency keys' session, stopped by its limit (`sampleWorkforce.ts`), as limit_resume.rs keeps it. */
let limitStops: LimitStop[] = [
  {
    id: 'sample-stop',
    projectId: 'sample-checkout',
    folder: '/Users/jules/ava/sessions/halden-store/idempotency-keys',
    agent: 'claude',
    account: 'claude-default',
    message: 'You’ve hit your limit · resets 6pm (Europe/Paris)',
    at: Date.now() - 36 * 60_000,
    resetsAt: nextHour(18),
    waiting: false,
  },
];

function setWaiting(folder: string, waiting: boolean): LimitStop[] {
  limitStops = limitStops.map((s) => (s.folder === folder ? { ...s, waiting } : s));
  return limitStops;
}

/** The accounts to go on with after a usage limit, as limits.rs orders them: the same agent first, the least used. */
function sampleFallbacks(agent: AgentKind, account: string | null): LimitFallback[] {
  const from = account ?? agents.agents.find((a) => a.kind === agent)?.accounts.find((x) => x.active)?.id ?? null;
  const used = (quota: { windows: { usedPercent: number }[] } | null) =>
    quota?.windows.length ? Math.max(...quota.windows.map((w) => w.usedPercent)) : null;
  return agents.agents
    .filter((a) => (a.kind === 'claude' || a.kind === 'codex') && a.path)
    .flatMap((a) =>
      a.accounts.map((x) => ({
        agent: a.kind,
        accountId: x.id,
        label: a.accounts.length > 1 ? `${a.name} · ${x.email ?? x.label}` : a.name,
        usedPercent: used(x.quota),
        signedIn: x.signedIn,
      })),
    )
    .filter((f) => !(f.agent === agent && f.accountId === from) && f.signedIn && (f.usedPercent ?? 0) < 100)
    .map((f) => ({ agent: f.agent, accountId: f.accountId, label: f.label, usedPercent: f.usedPercent }))
    .sort(
      (a, b) =>
        Number(a.agent !== agent) - Number(b.agent !== agent) ||
        (a.usedPercent ?? Infinity) - (b.usedPercent ?? Infinity),
    );
}

// The inbox: Halden's items as the app would derive them, with what the user did about them, in memory.
const inboxItems: InboxItem[] = sampleInbox();
const inboxDismissed = new Set<string>();
/** The sample asks the user settled, as the backend refuses a second answer or skip. */
const asksSettled = new Map<string, 'answered' | 'skipped'>();

/**
 * Settles a sample ask once, with the backend's errors; it then leaves the inbox and does not come back. A reply is
 * checked first, as `asks::model::settle` does (a questionnaire's answers, a review against its folder's canvas):
 * nothing is kept when it is refused. A skip keeps its note, as the agent reads it.
 */
function settleAsk(id: string, as: 'answered' | 'skipped', reply: AskReply | null, note: string | null = null): Inbox {
  const item = inboxItems.find((i) => i.ask?.id === id);
  const ask = item?.ask;
  if (!item || !ask) throw new Error(`The ask ${id} is gone: the agent may have withdrawn it.`);
  const settled = asksSettled.get(id);
  if (settled) throw new Error(`This ask was already ${settled}.`);
  let answer: AskAnswer | undefined;
  if (reply) {
    const refusal = questionnaireRefusal(ask, reply) ?? reviewRefusalOf(ask, reply);
    if (refusal) throw new Error(refusal);
    if (reply.kind === 'questionnaire') answer = { kind: 'questionnaire', answers: reply.answers, note: reply.note };
  } else {
    const kept = skipNote(note);
    answer = { kind: 'skipped', ...(kept ? { note: kept } : {}) };
  }
  item.ask = { ...ask, status: as, settledAt: Date.now(), ...(answer ? { answer } : {}) };
  asksSettled.set(id, as);
  inboxSnoozed.delete(`ask:${id}`);
  inboxDismissed.add(`ask:${id}`);
  return sampleInboxNow();
}

/**
 * A review reply against the canvas of the ask's folder, with Rust's sentences (`reviewRefusal`). The folder is the
 * project's, a top-level service's clone or a live session's; any other has a blank canvas, as a missing file reads in
 * Rust: its sections are gone.
 */
function reviewRefusalOf(ask: Ask, reply: AskReply): string | null {
  let canvas: Canvas | null = null;
  if (ask.body.kind === 'review') {
    const project = find(ask.projectId);
    const known =
      (project.path !== null && sameFolder(ask.folder, project.path)) ||
      project.services.some((s) => s.parentId === null && s.folder && sameFolder(s.folder, ask.folder)) ||
      sessionsOf(project).some((s) => !s.missing && sameFolder(s.path, ask.folder));
    // The canvas as it is, without opening it: a folder the Design view never showed has its file as it started.
    const unopened = ask.projectId === SAMPLE_DESIGN_PROJECT ? sampleCanvas() : null;
    canvas = known ? (designCanvases.peek(ask.folder) ?? unopened) : null;
  }
  return reviewRefusal(ask, reply, canvas);
}
const inboxSnoozed = new Map<string, number>(
  inboxItems.flatMap((i) => (i.snoozedUntil ? [[i.id, i.snoozedUntil] as const] : [])),
);

/** The sample items as the backend arranges them: task keys and titles from the projects, snoozed ones aside. */
function sampleInboxNow(): Inbox {
  const now = Date.now();
  const filled = inboxItems
    .filter((i) => !inboxDismissed.has(i.id))
    .map((i) => {
      const project = projects.find((p) => p.id === i.projectId);
      const task = project?.tasks.find((t) => t.id === i.taskId);
      const until = inboxSnoozed.get(i.id) ?? null;
      // A member's manager line on its team's chart, as inbox.rs gives it.
      const who =
        i.who?.memberId && project ? { ...i.who, managers: managerLine(project, bots, i.who.memberId) } : i.who;
      return {
        ...i,
        who,
        taskKey: task?.number && project?.key ? `${project.key}-${task.number}` : null,
        taskTitle: task?.title ?? i.taskTitle ?? null,
        snoozedUntil: until !== null && until > now ? until : null,
      };
    })
    // A review the user accepted (the task moved on) leaves, as in the app.
    .filter((i) => {
      if (i.kind !== 'review' || !i.id.startsWith('review:')) return true;
      const task = projects.find((p) => p.id === i.projectId)?.tasks.find((t) => t.id === i.taskId);
      return task?.status === 'inReview';
    })
    .sort((a, b) => b.at - a.at);
  return structuredClone({
    items: filled.filter((i) => i.snoozedUntil === null),
    snoozed: filled
      .filter((i) => i.snoozedUntil !== null)
      .sort((a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0)),
  });
}

// The demo's Developer works through a loop (editing, testing, shipping, a rest), so the project's room shows it
// walking from its desk to the lab, the launch pad and the dormitory.
const DEV_STEPS: [kind: string, detail: string][] = [
  ['editing', 'src/checkout/ApplePayButton.tsx'],
  ['testing', 'pnpm test checkout'],
  ['deploying', 'git push origin apple-pay'],
  ['idle', 'Waiting for review'],
];
let devStep = 0;
window.setInterval(() => {
  const [kind, detail] = DEV_STEPS[devStep++ % DEV_STEPS.length] ?? DEV_STEPS[0] ?? ['idle', ''];
  const last = events[events.length - 1];
  events.push({
    id: (last?.id ?? 0) + 1,
    at: Date.now(),
    projectId: 'sample-checkout',
    memberId: 'm-dev',
    cwd: '/Users/jules/ava/sessions/halden-store/apple-pay',
    runtime: 'claude',
    kind,
    detail,
    taskId: null,
    to: null,
  });
  if (events.length > 300) events.splice(0, events.length - 300);
}, 10_000);

/**
 * What the recorded agents of the demo (lib/demoTerminal.ts) do through AVA, as real ones do through the boards' MCP
 * server and their hooks: claim and move their task, link its pull request, report what they are doing, start members.
 */
export const demoAgents = {
  /** A task as an agent names it: its key, its title, its session's folder. */
  task(projectId: string, taskId: string): { key: string; title: string; description: string } | null {
    const project = projects.find((p) => p.id === projectId);
    const task = project?.tasks.find((t) => t.id === taskId);
    if (!project || !task) return null;
    const key = project.key && task.number ? `${project.key}-${task.number}` : task.id;
    return { key, title: task.title, description: task.description };
  },
  /** A member as the board names it: its bot's name. */
  name(projectId: string, memberId: string): string {
    const project = projects.find((p) => p.id === projectId);
    const member = project?.team?.members.find((m) => m.id === memberId);
    const bot = [...(project?.team?.bots ?? []), ...bots].find((b) => b.id === member?.botId);
    return bot?.name ?? 'An agent';
  },
  /** A change an agent makes to its task: saved, logged under its name, and the board follows. */
  update(projectId: string, taskId: string, change: Partial<Pick<Task, 'status' | 'pullRequest'>>, actor: string) {
    const project = projects.find((p) => p.id === projectId);
    const task = project?.tasks.find((t) => t.id === taskId);
    if (!project || !task) return;
    const logged =
      change.status && change.status !== task.status
        ? [{ at: Date.now(), actor, action: 'status' as const, from: task.status, to: change.status }]
        : [];
    const next = save({
      ...project,
      tasks: project.tasks.map((t) =>
        t.id === taskId ? staffed(project, { ...t, ...change, activity: [...(t.activity ?? []), ...logged] }) : t,
      ),
    });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
  },
  /** What a member is doing, as its hooks report it: Home's Team, the room and the cards read it. */
  event(projectId: string, memberId: string, cwd: string, kind: string, detail: string, taskId: string | null = null) {
    const last = events[events.length - 1];
    events.push({
      id: (last?.id ?? 0) + 1,
      at: Date.now(),
      projectId,
      memberId,
      cwd,
      runtime: 'claude',
      kind,
      detail,
      taskId,
      to: null,
    });
  },
  /** The orchestrator starts a member on a task (start_member): the project's view opens its session. */
  start(projectId: string, memberId: string, taskId: string, by = 'Orchestrator') {
    queueRun({ projectId, memberId, taskId, action: 'start', by, unlessRunning: false });
  },
};

/** A bot from what the UI sends: new when it has no id. */
function botFrom(input: BotInput, existing: Bot | undefined): Bot {
  const name = required(input.name, 'bot name');
  const id = existing?.id ?? crypto.randomUUID();
  // As `bots::save`: a new bot without an avatar is its AVA, an edit without one keeps its own.
  const avatar = input.avatar || existing?.avatar || 'ava';
  return {
    ...input,
    id,
    avatar,
    // Sent without an AVA, the one it had stays.
    ava: input.ava ?? existing?.ava ?? null,
    slug: existing?.slug ?? name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    createdAt: existing?.createdAt ?? Date.now(),
    name,
    runtimes: input.runtimes.length ? [...new Set(input.runtimes)] : ['claude'],
  };
}

/** A bot leaves every team it is in: its members go, their tasks back to nobody. */
function dropMembers(botId: string): void {
  for (const project of projects) {
    const gone = (project.team?.members ?? []).filter((m) => m.botId === botId).map((m) => m.id);
    if (!gone.length || !project.team) continue;
    const next = save({
      ...project,
      team: { ...project.team, members: project.team.members.filter((m) => !gone.includes(m.id)) },
      tasks: project.tasks.map((t) => ({ ...t, assignees: (t.assignees ?? []).filter((a) => !gone.includes(a)) })),
    });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
  }
}

/** Every global bot joins every project, as AVA does when one is made. */
function joinEveryProject(): void {
  for (const project of projects) {
    const next = save({ ...project, team: joinGlobals(project.team ?? { bots: [], members: [] }, bots) });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
  }
}

/** A stand-in avatar: initials on a colour, as no real person's picture belongs in the demo. */
function initials(name: string, color: string): string {
  const letters = name
    .split(/[\s-]+/)
    .map((w) => w.charAt(0).toUpperCase())
    .join('')
    .slice(0, 2);
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="${color}"/><text x="20" y="25.5" font-family="Inter,system-ui,sans-serif" font-weight="600" font-size="${letters.length > 1 ? 14 : 17}" fill="white" text-anchor="middle">${letters}</text></svg>`)}`;
}

const PALETTE = ['#5e6ad2', '#10a37f', '#d97757', '#e2a336', '#2563eb', '#b45309', '#7c3aed', '#0f766e', '#db2777'];
const avatarOf = (login: string) =>
  initials(login, PALETTE[[...login].reduce((n, c) => n + c.charCodeAt(0), 0) % PALETTE.length] ?? '#5e6ad2');

// People met on GitHub show their picture: stand-ins here, as for the account.
projects = projects.map((p) => ({
  ...p,
  team: p.team && {
    ...p.team,
    people: p.team.people?.map((person) => ({
      ...person,
      avatarUrl: person.avatarUrl ?? (person.login ? avatarOf(person.login) : null),
    })),
  },
}));

/** The services AVA can connect: the backend's own catalog. */
const sampleCatalog: CatalogIntegration[] = catalogJson.map((e) => ({
  ...e,
  category: CATEGORIES.find((c) => c.id === e.category)?.id ?? 'web',
  matches: ('matches' in e && e.matches) || [],
}));

/** The integrations connected for every project: Linear and Sentry, as a believable start. */
let globalIntegrations: ProjectIntegration[] = [
  { id: 'linear', keys: ['LINEAR_API_KEY'] },
  { id: 'sentry', keys: ['SENTRY_AUTH_TOKEN'] },
];

/** Services of the sample `.mcp.json` the user said not to suggest connecting. */
const dismissedSamples = new Set<string>();

function resolveSample(projectId: string): ResolvedIntegration[] {
  const own = find(projectId).integrations ?? [];
  const globals = globalIntegrations.map((g) => {
    const mine = own.find((o) => o.id === g.id);
    return mine ? { ...mine, source: 'override' as const } : { ...g, source: 'inherited' as const };
  });
  const only = own.filter((o) => !globalIntegrations.some((g) => g.id === o.id));
  return [...globals, ...only.map((o) => ({ ...o, source: 'project' as const }))];
}

/** Whether a sample server runs a catalog service (a URL's host, or a package on its command line). */
function runs(entry: CatalogIntegration, server: McpServer): boolean {
  const host = server.url?.split('://')[1]?.split(/[/:]/)[0];
  const words = [server.command ?? '', ...server.args];
  return entry.matches.some((m) => host === m || words.some((w) => w === m || w.startsWith(`${m}@`)));
}

function isOurs(entry: CatalogIntegration, server: McpServer): boolean {
  const spec = entry.server;
  if (!spec) return false;
  if ('url' in spec) return server.url === spec.url;
  return server.command === spec.command && server.args.join(' ') === spec.args.join(' ');
}

function sampleServers(projectId: string): IntegrationServer[] {
  const resolved = resolveSample(projectId);
  const out: IntegrationServer[] = [];
  for (const entry of sampleCatalog.filter((e) => e.server)) {
    const applied = resolved.find((r) => r.id === entry.id);
    const own = sampleMcp.some((s) => s.name === entry.id && isOurs(entry, s));
    const other = sampleMcp.find((s) => !(s.name === entry.id && isOurs(entry, s)) && runs(entry, s));
    const source = applied?.source ?? null;
    if (applied) {
      if (own) out.push({ id: entry.id, source, state: { kind: 'added' } });
      else if (other) out.push({ id: entry.id, source, state: { kind: 'foreign', name: other.name } });
      else out.push({ id: entry.id, source, state: { kind: 'available' } });
    } else if ((own || other) && !dismissedSamples.has(entry.id)) {
      out.push({ id: entry.id, source, state: { kind: 'unconnected', name: other?.name ?? entry.id } });
    }
  }
  return out;
}

/**
 * Which accounts the demo user has connected: `both` (GitHub and gitlab.com, the default), `github`, `gitlab` (gitlab.com
 * and Halden's own instance, no GitHub) or `none`. Set with `?accounts=gitlab` or `localStorage['ava.sample.accounts']`.
 */
const DEMO_ACCOUNTS = (() => {
  const asked =
    (typeof location !== 'undefined' ? new URLSearchParams(location.search).get('accounts') : null) ??
    (typeof localStorage !== 'undefined' ? localStorage.getItem('ava.sample.accounts') : null);
  return asked === 'github' || asked === 'gitlab' || asked === 'none' ? asked : 'both';
})();

let account: GitHubAccount | null =
  DEMO_ACCOUNTS === 'both' || DEMO_ACCOUNTS === 'github'
    ? { login: 'jules-moreau', name: 'Jules Moreau', avatarUrl: initials('Jules Moreau', '#5e6ad2') }
    : null;

const inHours = (h: number) => Date.now() + h * hour;

let agents: AgentsOverview = {
  claudeQuotaTracking: { enabled: true, wrapsPrevious: false },
  agents: [
    {
      kind: 'claude',
      name: 'Claude Code',
      path: '/Users/jules/.local/bin/claude',
      version: '2.1.339',
      accounts: [
        {
          id: 'claude-default',
          kind: 'claude',
          label: 'Default',
          home: '/Users/jules/.claude',
          isDefault: true,
          active: true,
          signedIn: true,
          email: 'jules@halden.dev',
          plan: 'Max',
          organization: 'Halden',
          quota: {
            updatedAt: Date.now() - 12 * 60_000,
            windows: [
              { label: '5-hour', usedPercent: 64, resetsAt: inHours(2.3) },
              { label: 'Weekly', usedPercent: 31, resetsAt: inHours(70) },
            ],
          },
        },
        {
          id: 'claude-work',
          kind: 'claude',
          label: 'Client work',
          home: '/Users/jules/Library/Application Support/dev.theobiet.ava/agent-accounts/claude/work',
          isDefault: false,
          active: false,
          signedIn: true,
          email: 'pm@client.io',
          plan: 'Pro',
          organization: null,
          quota: null,
        },
      ],
    },
    {
      kind: 'codex',
      name: 'Codex',
      path: '/Users/jules/.local/bin/codex',
      version: '0.169.0',
      accounts: [
        {
          id: 'codex-default',
          kind: 'codex',
          label: 'Default',
          home: '/Users/jules/.codex',
          isDefault: true,
          active: true,
          signedIn: true,
          email: 'jules@halden.dev',
          plan: 'Plus',
          organization: null,
          quota: {
            updatedAt: Date.now() - 3 * hour,
            windows: [{ label: 'Weekly', usedPercent: 92, resetsAt: inHours(30) }],
          },
        },
      ],
    },
    {
      kind: 'cursor',
      name: 'Cursor',
      path: '/Users/jules/.local/bin/cursor-agent',
      version: '2025.09.18-7ae6800',
      accounts: [
        {
          id: 'cursor-default',
          kind: 'cursor',
          label: 'Default',
          home: '/Users/jules/.cursor',
          isDefault: true,
          active: true,
          signedIn: true,
          email: 'jules@halden.dev',
          plan: 'Pro',
          organization: null,
          quota: {
            updatedAt: Date.now() - 40_000,
            windows: [
              { label: 'Cursor Models', usedPercent: 47, resetsAt: inHours(125) },
              { label: 'Other Models', usedPercent: 18, resetsAt: inHours(125) },
              { label: 'Plan', usedPercent: 34, resetsAt: inHours(125) },
            ],
          },
        },
      ],
    },
    { kind: 'antigravity', name: 'Antigravity', path: null, version: null, accounts: [] },
    {
      kind: 'kilo',
      name: 'Kilo',
      balance: 12.48,
      path: '/Users/jules/.nvm/versions/node/v24.13.0/bin/kilo',
      version: '7.0.46',
      accounts: [
        {
          id: 'kilo-default',
          kind: 'kilo',
          label: 'Default',
          home: '/Users/jules/.config/kilo',
          isDefault: true,
          active: true,
          signedIn: true,
          email: null,
          plan: null,
          organization: null,
          quota: null,
        },
      ],
    },
    {
      kind: 'opencode',
      name: 'OpenCode',
      path: '/Users/jules/.opencode/bin/opencode',
      version: '1.19.6',
      accounts: [
        {
          id: 'opencode-default',
          kind: 'opencode',
          label: 'Default',
          home: '/Users/jules/.config/opencode',
          isDefault: true,
          active: true,
          signedIn: true,
          email: null,
          // Halden runs its own models behind the VPN: a provider of opencode.json.
          plan: 'opencode, halden-llm',
          organization: null,
          quota: null,
        },
      ],
    },
  ],
};

/** What `opencode models` and `kilo models` list in the demo: Halden's internal models first. */
const AGENT_MODELS: Partial<Record<AgentKind, string[]>> = {
  opencode: [
    'halden-llm/qwen3-coder-480b',
    'halden-llm/devstral-2-123b',
    'halden-llm/gpt-oss-120b',
    'opencode/big-pickle',
    'opencode/deepseek-v4.1-flash-free',
    'anthropic/claude-sonnet-4-5',
    'openai/gpt-5.5',
  ],
  kilo: [
    'kilo/kilo-auto/free',
    'kilo/~anthropic/claude-sonnet-latest',
    'kilo/~openai/gpt-sol-latest',
    'kilo/~google/gemini-pro-latest',
    'kilo/~z-ai/glm-latest:free',
  ],
};

function usageGroup(key: string, kind: 'claude' | 'codex' | null, scale: number) {
  return {
    key,
    kind,
    requests: Math.round(900 * scale),
    input: Math.round(40_000 * scale),
    output: Math.round(1_200_000 * scale),
    cacheRead: Math.round(90_000_000 * scale),
    cacheWrite: Math.round(4_000_000 * scale),
    cost: 120 * scale,
  };
}

const sampleRepos: GitHubRepo[] = [
  ['store-web', 'Storefront, Next.js', false, 2],
  ['store-api', 'Orders and catalog API', true, 5],
  ['payments-gateway', 'Stripe and PayPal adapters', true, 26],
  ['mobile-app', 'React Native client', false, 50],
  ['design-tokens', null, false, 24 * 9],
  ['infra', 'Terraform for every environment', true, 24 * 40],
].map(([name, description, isPrivate, hoursAgo]) => ({
  name: String(name),
  fullName: `halden/${String(name)}`,
  url: `https://github.com/halden/${String(name)}`,
  description: description === null ? null : String(description),
  private: Boolean(isPrivate),
  pushedAt: new Date(Date.now() - Number(hoursAgo) * hour).toISOString(),
}));

function task(
  id: string,
  title: string,
  status: Task['status'],
  serviceId: string | null,
  parentId: string | null = null,
): Task {
  return {
    id,
    title,
    description: '',
    status,
    serviceId,
    serviceIds: serviceId ? [serviceId] : [],
    parentId,
    createdAt: Date.now(),
    priority: null,
    version: null,
    due: null,
    pullRequest: null,
    issue: null,
  };
}

function depth(tasks: Task[], id: string): number {
  const parentId = tasks.find((t) => t.id === id)?.parentId;
  return parentId ? 1 + depth(tasks, parentId) : 0;
}

function descendants(tasks: Task[], id: string): string[] {
  return tasks.filter((t) => t.parentId === id).flatMap((t) => [t.id, ...descendants(tasks, t.id)]);
}

/** The demo user's account and organizations, as GitHub lists them. */
const sampleOwners: GitHubOwner[] = [
  { login: 'jules-moreau', name: 'Jules Moreau', avatarUrl: initials('Jules Moreau', '#5e6ad2'), kind: 'user' },
  { login: 'halden', name: null, avatarUrl: initials('Halden', '#0f766e'), kind: 'org' },
  { login: 'halden-labs', name: null, avatarUrl: initials('Halden Labs', '#b45309'), kind: 'org' },
  { login: 'tidewater-surf', name: null, avatarUrl: initials('Tidewater', '#2563eb'), kind: 'org' },
];

/** An organization's repositories: name, description, private, pushed and created (hours ago), archived, fork. */
type OrgRepo = [string, string | null, boolean, number, number, boolean?, boolean?];
const ORG_REPOS: Record<string, OrgRepo[]> = {
  'tidewater-surf': [
    ['tidewater-app', 'The booking app, React Native', true, 1, 24 * 300],
    ['bookings-api', 'Lessons, rentals and payments', true, 3, 24 * 290],
    ['tide-charts', 'Tide and swell forecasts from the NOAA feed', false, 20, 24 * 5],
    ['instructor-portal', 'Schedules and payouts for the instructors', true, 30, 24 * 11],
    ['tidewater-push', 'Push notifications worker', true, 24 * 4, 24 * 200],
    ['tidewater-web-legacy', 'The old booking site, before the app', false, 24 * 400, 24 * 900, true],
    ['react-native-calendars', 'Fork with the lesson-slot fixes', false, 24 * 60, 24 * 120, false, true],
  ],
  halden: [
    ['store-web', 'Storefront, Next.js', false, 2, 24 * 500],
    ['payments-api', 'Stripe and PayPal adapters', true, 5, 24 * 480],
    ['atlas', 'The developer portal', false, 24, 24 * 600],
    ['atlas-search', 'Search indexer for the portal', false, 48, 24 * 300],
    ['release-bot', 'Writes the release notes', true, 24 * 3, 24 * 200],
    ['design-tokens', null, false, 24 * 9, 24 * 700],
  ],
  'halden-labs': [
    ['voice-orders', 'Ordering by voice, an experiment', true, 24 * 12, 24 * 40],
    ['edge-cache', 'Image cache at the edge', false, 24 * 30, 24 * 90, true],
  ],
};

/** The demo vault's remote, once backed up. */
let vaultRemote: string | null = null;

/** The demo user's GitLab accounts: gitlab.com and Halden's own instance. */
let gitLabAccounts: GitLabAccount[] = [
  ...(DEMO_ACCOUNTS === 'both' || DEMO_ACCOUNTS === 'gitlab'
    ? [
        {
          host: 'gitlab.com',
          login: 'jules-moreau',
          name: 'Jules Moreau',
          avatarUrl: initials('Jules Moreau', '#5e6ad2'),
          webUrl: 'https://gitlab.com/jules-moreau',
        },
      ]
    : []),
  ...(DEMO_ACCOUNTS === 'gitlab'
    ? [
        {
          host: 'gitlab.halden.dev',
          login: 'jmoreau',
          name: 'Jules Moreau',
          avatarUrl: initials('Jules Moreau', '#e24329'),
          webUrl: 'https://gitlab.halden.dev/jmoreau',
        },
      ]
    : []),
];

/** The hosts the demo's GitLab CLI is signed in to. */
const GITLAB_HOSTS = ['gitlab.com', 'gitlab.halden.dev'];

/** GitLab projects by group: name, description, private, pushed and created (hours ago), archived, fork. */
const GITLAB_REPOS: Record<string, Record<string, OrgRepo[]>> = {
  'gitlab.com': {
    'halden/store': [
      ['email-worker', 'Sends the store’s order and shipping emails', true, 6, 24 * 300],
      ['search-indexer', 'Feeds the product search from the catalogue', true, 30, 24 * 20],
    ],
    'halden/platform': [
      ['infra', 'Terraform and the Kubernetes manifests', true, 3, 24 * 520],
      ['terraform-modules', 'Shared modules for every environment', false, 24 * 6, 24 * 410],
      ['ci-templates', 'The pipelines every project includes', false, 24 * 14, 24 * 380, true],
    ],
    'jules-moreau': [['dotfiles', 'Shell, editor and git settings', false, 24 * 40, 24 * 900]],
  },
  'gitlab.halden.dev': {
    'halden/warehouse': [
      ['stock-sync', 'Stock levels from the warehouse system', true, 12, 24 * 200],
      ['label-printer', 'Shipping labels for the packing stations', true, 24 * 9, 24 * 150],
    ],
  },
};

function gitLabProjects(host: string, group: string | null): GitHubRepo[] {
  const groups = GITLAB_REPOS[host] ?? {};
  return Object.entries(groups)
    .filter(([g]) => group === null || g === group || g.startsWith(`${group}/`))
    .flatMap(([g, list]) =>
      list.map(([name, description, isPrivate, pushed, created, archived, fork]) => ({
        name,
        fullName: `${g}/${name}`,
        url: `https://${host}/${g}/${name}`,
        description,
        private: isPrivate,
        pushedAt: new Date(Date.now() - pushed * hour).toISOString(),
        createdAt: new Date(Date.now() - created * hour).toISOString(),
        archived: archived ?? false,
        fork: fork ?? false,
      })),
    )
    .sort((a, b) => b.pushedAt.localeCompare(a.pushedAt));
}

function gitLabAccountOf(host: string): GitLabAccount {
  const found = gitLabAccounts.find((a) => a.host === host);
  if (!found) throw new Error(`Connect your GitLab account on ${host} in Settings first.`);
  return found;
}

function orgRepos(login: string): GitHubRepo[] {
  if (login === 'jules-moreau') return structuredClone(sampleRepos);
  return (ORG_REPOS[login] ?? []).map(([name, description, isPrivate, pushed, created, archived, fork]) => ({
    name,
    fullName: `${login}/${name}`,
    url: `https://github.com/${login}/${name}`,
    description,
    private: isPrivate,
    pushedAt: new Date(Date.now() - pushed * hour).toISOString(),
    createdAt: new Date(Date.now() - created * hour).toISOString(),
    archived: archived ?? false,
    fork: fork ?? false,
  }));
}

/** The repositories on this Mac in the demo: the services' clones, each folder once. */
function clones(project: Project): Service[] {
  const seen = new Set<string>();
  return project.services.filter((s) => {
    if (s.parentId !== null || !s.folder || seen.has(s.folder)) return false;
    seen.add(s.folder);
    return true;
  });
}

const lastFolder = (path: string) => path.replace(/\/+$/, '').split('/').pop() ?? path;

function repo(url: string): Repo | null {
  const match = /^(?:https?:\/\/)?([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!match?.[1] || !match[2]?.includes('/')) return null;
  const host = match[1];
  // Halden's own GitHub Enterprise answers as GitHub; any other host is a GitLab.
  let provider: Repo['provider'] = 'gitlab';
  if (host === 'github.com') provider = 'github';
  else if (host === 'github.halden.dev') provider = 'githubEnterprise';
  return {
    provider,
    url: `https://${host}/${match[2]}`,
    host,
    path: match[2],
  };
}

/**
 * AVA Code's own releases, as GitHub has them: an experimental build every few hours from its board, the patch notes
 * its agents write. Its project's Releases (in the dogfood demo) and Settings → Patch notes both show them.
 */
const AVA_RELEASES: AppRelease[] = (
  [
    [
      '0.5.0-exp.6',
      1,
      '### Fixed\n\n- Members an agent starts run in a session of their own, on their task, without taking over yours.\n- A chat keeps the conversation its terminal had.',
    ],
    [
      '0.5.0-exp.5',
      1.6,
      '### Improved\n\n- Code: the tabs are the top row, with + after the last one; a launcher when nothing is open.',
    ],
    [
      '0.5.0-exp.4',
      3.1,
      '### New\n\n- A Cloudflare tab: the project’s zone, DNS, R2 buckets and deployments.\n- Railway: the environment as a canvas, with each deployment and its logs.',
    ],
    [
      '0.5.0-exp.3',
      3.3,
      '### New\n\n- Each project has an orchestrator session: give it work, it starts the team’s members on the tasks that are ready.',
    ],
    [
      '0.5.0-exp.2',
      3.6,
      '### Fixed\n\n- Integration keys live in `~/.ava/config.json`: no more keychain prompt in every terminal.',
    ],
    [
      '0.5.0-exp.1',
      7,
      '### New\n\n- A session shows its repository, in a project of several.\n\n### Fixed\n\n- Opening a session clears its bell.\n- The chat’s side panel reaches the folders its agent worked in.',
    ],
    [
      '0.4.0',
      7.5,
      '### New\n\n- Projects of several repositories, or a whole GitHub organization.\n- Sessions, Source control and Releases pick their repository.',
    ],
  ] as const
).map(([version, hours, body]) => ({
  tag: `v${version}`,
  name: `AVA Code v${version}`,
  body,
  publishedAt: new Date(Date.now() - hours * 3_600_000).toISOString(),
  prerelease: version.includes('-'),
  url: `https://github.com/TheoBIET/AVA-Code/releases/tag/v${version}`,
}));

/** The demo projects' GitHub releases: what their services shipped before the version on the board. */
function sampleReleases(project: Project): ServiceRelease[] {
  const ava = project.services.find((s) => s.repo?.path === 'TheoBIET/AVA-Code');
  if (ava) return AVA_RELEASES.map((r) => ({ ...r, name: r.tag, serviceId: ava.id }));
  const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const release = (service: Service, tag: string, days: number, body: string): ServiceRelease => ({
    serviceId: service.id,
    tag,
    name: tag,
    body,
    publishedAt: at(days),
    prerelease: false,
    url: `https://github.com/${service.repo?.path ?? ''}/releases/tag/${tag}`,
  });
  const app = project.services.find((s) => s.repo?.path === 'tidewater-surf/tidewater-app');
  const bookings = project.services.find((s) => s.repo?.path === 'tidewater-surf/bookings-api');
  const push = project.services.find((s) => s.repo?.path === 'tidewater-surf/tidewater-push');
  if (app && bookings) {
    return [
      release(
        app,
        'v0.9.0',
        6,
        '### Features\n\n- Sign in with Apple.\n- The tide chart on the lesson page.\n\n### Fixes\n\n- Android keeps the booking after the app is closed.',
      ),
      release(app, 'v0.8.2', 20, '### Fixes\n\n- Times show in the surf school’s time zone.'),
      release(
        bookings,
        'v1.4.0',
        4,
        '### Features\n\n- `POST /bookings/sync` takes a batch of offline bookings.\n\n### Changes\n\n- Deposits are held, not charged, until the lesson.',
      ),
      release(bookings, 'v1.3.0', 27, '### Features\n\n- Board rentals have their own stock.'),
      ...(push
        ? [
            release(
              push,
              'v0.3.0',
              12,
              '### Features\n\n- A reminder the evening before a lesson, with the tide and the wind.',
            ),
          ]
        : []),
    ];
  }
  const web = project.services.find((s) => s.repo?.path === 'halden/store-web');
  const api = project.services.find((s) => s.repo?.path === 'halden/payments-api');
  if (!web || !api) return [];
  return [
    release(
      web,
      'v2.4.0',
      9,
      '### Features\n\n- Order history shows refunds.\n- Gift messages at checkout.\n\n### Fixes\n\n- The basket keeps its coupon after sign-in.',
    ),
    release(
      api,
      'v2.4.0',
      9,
      '### Features\n\n- Refund webhooks are retried for 72 hours.\n\n### Changes\n\n- Amounts are integers in minor units everywhere.',
    ),
    release(web, 'v2.3.1', 31, '### Fixes\n\n- Safari no longer loses the shipping address on back.'),
  ];
}

// The Design view's canvases and design servers. The Halden Store's copies all start from its sample canvas, with its
// dev server running: its frames show the static pages of `public/design-demo/halden-store/`.
const sampleDesignRoots = new Set<string>();
const designCanvases = new BrowserCanvases({
  emit: (state) => browserDesignEvents.canvas.emit(state),
  seed: (root) => (sampleDesignRoots.has(root) ? sampleCanvas() : null),
});
const designMedia = new BrowserMedia();
const designServers = new Map<string, ServerStatus>();
const designConfigs = new Map<string, DesignServerConfig>();

/** The copy the Design view shows: the open session's folder, else the project's (`design::open::ui_root`). */
function designRoot(projectId: string): string {
  const project = find(projectId);
  const root = project.workspace ?? project.path ?? `${HOME}/dev/${project.id}`;
  if (projectId === SAMPLE_DESIGN_PROJECT) sampleDesignRoots.add(root);
  return root;
}

function shownDesignRoot(projectId: string, root: string): string {
  if (designRoot(projectId) !== root) throw new Error('The design changed under you — reopen it.');
  return root;
}

function designServer(projectId: string): ServerStatus {
  const root = designRoot(projectId);
  let status = designServers.get(root);
  if (!status) {
    status = projectId === SAMPLE_DESIGN_PROJECT ? demoServer(root) : stoppedServer(root);
    designServers.set(root, status);
  }
  return structuredClone(status);
}

function setDesignServer(status: ServerStatus): ServerStatus {
  designServers.set(status.folder, status);
  browserDesignEvents.server.emit(structuredClone(status));
  return structuredClone(status);
}

function find(id: string): Project {
  const project = projects.find((p) => p.id === id);
  if (!project) throw new Error('Not found: it may have been deleted.');
  return project;
}

function save(project: Project): Project {
  projects = projects.map((p) => (p.id === project.id ? project : p));
  return structuredClone(project);
}

/** What an edit changes that the activity feed and the sprints read: the status and the sprint. */
function changesOf(project: Project, task: Task, fields: Partial<Pick<Task, 'status' | 'sprintId'>>): TaskActivity[] {
  const out: TaskActivity[] = [];
  const at = Date.now();
  if (fields.status !== undefined && fields.status !== task.status)
    out.push({ at, actor: 'you', action: 'status', from: task.status, to: fields.status });
  if (fields.sprintId !== undefined && (fields.sprintId ?? null) !== (task.sprintId ?? null)) {
    const name = (id: string | null | undefined) => project.sprints?.list.find((s) => s.id === id)?.name ?? null;
    out.push({ at, actor: 'you', action: 'sprint', from: name(task.sprintId), to: name(fields.sprintId) });
  }
  return out;
}

function required(value: string, what: string): string {
  if (value.trim() === '') throw new Error(`The ${what} cannot be empty.`);
  return value.trim();
}

function newService(name: string, repoUrl: string): Service {
  return {
    id: crypto.randomUUID(),
    name: required(name, 'service name'),
    repo: repo(repoUrl),
    createdAt: Date.now(),
    parentId: null,
    path: null,
    manifest: null,
    workspace: null,
    inspectedAt: null,
    icon: null,
  };
}

function manifest(path: string, name: string, version: string, description: string | null, stack: string[]): Manifest {
  return { path, ecosystem: 'node', name, version, description, stack };
}

/** What reading a repository finds, in the sample: `store-web` is a monorepo. */
function sampleInspection(service: Service): Pick<Service, 'manifest' | 'workspace'> {
  if (service.repo?.path === 'halden/store-web') {
    return {
      manifest: manifest('', 'store-web', '2.4.0', 'The Halden store, web and admin', ['Turborepo']),
      workspace: {
        tool: 'pnpm workspace',
        packages: [
          manifest('apps/admin', '@halden/admin', '0.9.2', 'Back office for orders and refunds', ['Vite', 'React']),
          manifest('apps/web', '@halden/web', '2.4.0', 'The storefront', ['Next.js', 'React', 'Tailwind']),
          manifest('packages/checkout', '@halden/checkout', '1.1.0', 'Checkout flow and payment widgets', ['React']),
          manifest('packages/ui', '@halden/ui', '0.12.0', null, ['React', 'Tailwind']),
        ],
      },
    };
  }
  return {
    manifest: manifest('', service.repo?.path.split('/').pop() ?? service.name, '1.0.0', null, []),
    workspace: null,
  };
}

let keepAwake: KeepAwakeStatus = { mode: 'agent', active: true };

function port(number: number, name: string, address: string, folder: string | null): Port {
  return { port: number, pid: number * 7, name, address, cwd: folder, folder, external: folder === null };
}

/** The demo projects' sessions by their first folder, so a project given a parent folder keeps them. */
const SESSION_FOLDERS: Record<string, string> = { 'sample-checkout': 'halden-store', 'sample-tidewater': 'tidewater' };

/** A task's pull requests after a change, as `tasks::pull_list` keeps them: the one-link field edits the first. */
function pullsOf(task: Task, fields: TaskFields): Pick<Task, 'pullRequest' | 'pullRequests'> {
  const list = [...(fields.pullRequests ?? pullsOfTask(task))];
  const first = fields.pullRequest?.trim() || null;
  if (first && list[0] !== first) {
    if (list.length) list[0] = first;
    else list.push(first);
  } else if (!first && list.length) list.shift();
  const pullRequests = [...new Set(list)];
  return { pullRequest: pullRequests[0] ?? null, pullRequests };
}

/** A multi-repo session's numbers from its members', as `session_groups::aggregate` adds them up. */
function regroup(group: Session): Session {
  const members = group.members ?? [];
  return {
    ...group,
    changes: members.reduce((n, m) => n + m.changes, 0),
    ahead: members.reduce((n, m) => n + m.ahead, 0),
    behind: Math.max(0, ...members.map((m) => m.behind)),
  };
}

/** The sessions of a project, kept by its folder's name. */
function sessionsOf(project: Project): Session[] {
  const folder = SESSION_FOLDERS[project.id] ?? project.path?.split('/').pop();
  if (!folder) return [];
  sampleSessions[folder] ??= [];
  return sampleSessions[folder];
}

const delay = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));

let boardAccess: BoardAccess = { links: [], outside: true };

/** Halden Store's team on the sample sync server. */
let sampleShared: SharedState = {
  synced: true,
  online: true,
  error: null,
  login: 'jules',
  role: 'owner',
  autoAccept: false,
  members: [
    { login: 'jules', role: 'owner' },
    { login: 'marc', role: 'member' },
    { login: 'ines', role: 'member' },
  ],
  requests: [{ login: 'sofia', canPush: true, at: Date.now() - 40 * 60_000 }],
  claims: [
    {
      taskId: 't1b',
      login: 'ines',
      agent: 'codex',
      session: 'apple-pay',
      at: Date.now() - 25 * 60_000,
      heartbeat: Date.now() - 60_000,
    },
    {
      taskId: 't3',
      login: 'marc',
      agent: 'claude',
      session: 'partial-refunds',
      at: Date.now() - 50 * 60_000,
      heartbeat: Date.now() - 2 * 60_000,
    },
  ],
  link: 'https://sync.halden.dev/join/halden-store',
  warning: null,
  signIn: null,
  refused: [],
  collectsUsage: true,
};

/** The user's requests to join that wait for an owner, and the shared projects joined in this session. */
let samplePending: PendingJoin[] = [];
const sampleJoined = new Set<string>();
/** The sync servers the user is signed in to, and the sign-ins polled once (the next poll signs in). */
const sampleSyncSessions = new Set<string>(['https://sync.halden.dev']);
const samplePolled = new Set<string>();

/** A shared project other than Halden Store's: the user alone on it, so the sample team shows only there. */
function soloShared(project: Project): SharedState {
  const link = project.shared;
  return {
    synced: true,
    online: true,
    error: null,
    login: 'jules',
    role: sampleJoined.has(link?.id ?? '') ? 'member' : 'owner',
    autoAccept: false,
    members: [{ login: 'jules', role: sampleJoined.has(link?.id ?? '') ? 'member' : 'owner' }],
    requests: [],
    claims: [],
    link: link ? `${link.server}/join/${link.id}` : '',
    warning: null,
    signIn: null,
    refused: [],
    collectsUsage: false,
  };
}

/** The user's access to a sample shared project: joined in this session, asked, or none. */
function sharedAccess(id: string): 'member' | 'requested' | 'none' {
  if (sampleJoined.has(id)) return 'member';
  return samplePending.some((j) => j.id === id) ? 'requested' : 'none';
}

function sharedChanged(projectId: string) {
  window.dispatchEvent(new CustomEvent('ava-sample-shared', { detail: { kind: 'changed', projectId } }));
}
const VAULT = '/Users/jules/Documents/Halden Vault';
/** Home's chat: the lead's conversations in the demo. */
let homeChats: HomeChat[] = sampleHomeChats();
const vaultHours: [string, number][] = [
  ['journal/2026-12-09.md', 1],
  ['projects/halden-store/log/2026-12-09.md', 2],
  ['projects/halden-store/MEMORY.md', 3],
  ['projects/halden-store/notes/stripe-elements.md', 30],
  ['projects/halden-store/notes/checkout-flow.md', 32],
  ['projects/halden-store/notes/inventory-sync.md', 60],
  ['projects/halden-store/notes/shipping-rates.md', 90],
  ['projects/halden-store/notes/launch-checklist.md', 5],
  ['projects/tidewater/MEMORY.md', 200],
  ['projects/tidewater/notes/tidewater-booking.md', 220],
  ['inbox/2026-12-09-claude-code-release-day.md', 4],
  ['shared/MEMORY.md', 50],
  ['shared/decisions/ADR-0001-obsidian-vault-as-shared-memory.md', 300],
  ['shared/conventions/writing-in-the-vault.md', 300],
  ['shared/conventions/language-and-tone.md', 300],
  ['shared/references/ava-environment.md', 300],
  ['research/multi-agent-memory-obsidian.md', 900],
  ['skills/vault-memory/SKILL.md', 300],
  ['_meta/ARCHITECTURE.md', 300],
  ['_meta/DREAMS.md', 20],
  ['Home.md', 300],
  ['AGENTS.md', 300],
];

const sampleScm: Scm = {
  branch: 'stripe-elements',
  upstream: 'origin/stripe-elements',
  ahead: 1,
  behind: 2,
  hasCommits: true,
  staged: [{ path: 'packages/ui/src/button.tsx', letter: 'A', from: null }],
  changes: [
    { path: 'apps/web/src/checkout/CheckoutForm.tsx', letter: 'M', from: null },
    { path: 'apps/web/src/checkout/pay.ts', letter: 'M', from: null },
    { path: 'docs/old.md', letter: 'D', from: null },
    { path: 'apps/web/src/checkout/CouponField.tsx', letter: 'U', from: null },
  ],
  conflicts: [{ path: 'apps/web/src/checkout/stripe.ts', letter: 'C', from: null }],
};

let demoAutomations: AutomationRecord[] = sampleAutomations();
/** The automation templates, read from the same files as the backend's (automation_templates.rs). */
const TEMPLATE_FILES = import.meta.glob<string>('../../src-tauri/resources/automation-templates/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const TEMPLATE_ORDER = ['dependency-updates', 'issue-triage', 'flaky-tests', 'stale-branches', 'daily-standup'];

// The nudge's demo, for its screenshots only (`localStorage['ava.demo.nudge']`): Partial refunds' Codex has run 31 minutes
// without the user.
if (typeof localStorage !== 'undefined' && localStorage.getItem('ava.demo.nudge'))
  markWorking(`${SESSIONS}/halden-store/partial-refunds`, Date.now() - 31 * 60_000);

/** The stdio MCP servers Halden Store shares between its sessions (the demo starts with context7 shared). */
const sharedMcp = new Set<string>(['sample-checkout/context7']);
/** Halden Store's stdio servers and what one copy weighs. */
const DEMO_MCP: [string, number][] = [
  ['playwright', 148e6],
  ['github', 61e6],
  ['context7', 54e6],
];

/** A session's ports and database, as isolation.rs works them out from the demo projects' env files. */
function demoIsolation(path: string): Isolation {
  const all = Object.values(sampleSessions).flat();
  const at = all.findIndex((s) => s.path === path);
  const session = all[at];
  const slot = Math.max(0, at);
  const base = 41_000 + slot * 20;
  const store = path.includes('/halden-store/');
  const names = store ? ['PORT', 'VITE_PORT', 'API_PORT', 'STORYBOOK_PORT'] : ['PORT', 'VITE_PORT'];
  const ports = names.map((name, i) => ({ name, port: base + i }));
  const suffix = (session?.name ?? 'session')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  let database: Isolation['database'] = null;
  if (store) {
    database = {
      kind: 'postgres',
      variable: 'DATABASE_URL',
      url: `postgresql://halden:halden@localhost:5432/halden_store_${suffix}`,
      name: `halden_store_${suffix}`,
      original: 'halden_store',
      source: '.env.example',
    };
  } else if (path.includes('/tidewater-app/') || path.includes('/bookings-api/')) {
    database = {
      kind: 'sqlite',
      variable: 'DATABASE_URL',
      url: `file:./data/bookings-${suffix}.db`,
      name: `bookings-${suffix}.db`,
      original: 'bookings.db',
      source: '.env',
    };
  }
  const env: [string, string][] = ports.map((p) => [p.name, String(p.port)]);
  if (database) env.push([database.variable, database.url]);
  return { slot, ports, database, file: `${path}/.env.ava`, env };
}

/** A side question's answer in the demo: about the session, in a few lines. */
function asideAnswer(question: string, session: string): string {
  const q = question.toLowerCase();
  if (q.includes('left') || q.includes('remain') || q.includes('todo'))
    return `Left in **${session}**: the 3-D Secure frame on Safari (2 specs), then removing the \`checkout.paymentElement\` flag. Nothing is uncommitted beyond \`CheckoutForm.tsx\` and \`pay.ts\`.`;
  if (q.includes('why'))
    return `From its last messages: it chose this to keep saved cards working while the new path ships behind a flag. The diff against \`main\` touches 6 files, all under \`apps/web/src/checkout/\`.`;
  return `In **${session}**, the agent is on its third check of the goal. Its branch is 4 commits ahead of \`main\`; the last one is "Payment Element in place of the card input". Nothing it said contradicts the task's checklist.`;
}
let demoRuns: Run[] = sampleRuns();
/** The delegations of the preview: Halden Store's lead and its children. */
let demoDelegations: Delegation[] = sampleDelegations();
function changeDelegation(id: string, change: (d: Delegation) => Delegation) {
  demoDelegations = demoDelegations.map((d) => (d.id === id ? change(d) : d));
  window.dispatchEvent(new Event(DELEGATIONS_CHANGED));
}

/** An automation as listed: when it is due (as automations.rs says it) and its last run. */
function automationView(automation: AutomationRecord): Automation {
  const anchor = new Date(automation.lastFired ?? automation.createdAt);
  const next = automation.enabled && isScheduled(automation.trigger) ? nextAfter(automation.trigger, anchor) : null;
  return {
    ...automation,
    nextRun: next ? Math.max(next.getTime(), Date.now()) : null,
    lastRun: [...demoRuns].reverse().find((r) => r.automationId === automation.id) ?? null,
  };
}

/** A demo run: queued, running a few seconds later, then done with a believable answer. */
function demoRun(
  fields: Pick<Run, 'projectId' | 'automationId' | 'taskId' | 'title'>,
  spec: Automation['action'],
): Run {
  const run: Run = {
    ...fields,
    id: `run-${Date.now()}`,
    agent: spec.agent,
    model: spec.model,
    place: spec.place,
    cwd: null,
    branch: null,
    status: 'queued',
    attempt: 1,
    createdAt: Date.now(),
    startedAt: null,
    endedAt: null,
    prompt: spec.prompt,
    result: null,
    error: null,
    costUsd: null,
    inputTokens: null,
    outputTokens: null,
    turns: null,
    conversation: null,
  };
  demoRuns.push(run);
  const change = (patch: Partial<Run>) => {
    demoRuns = demoRuns.map((r) => (r.id === run.id ? { ...r, ...patch } : r));
  };
  setTimeout(() => change({ status: 'running', startedAt: Date.now() }), 1200);
  setTimeout(() => {
    if (demoRuns.find((r) => r.id === run.id)?.status !== 'running') return;
    change({
      status: 'done',
      endedAt: Date.now(),
      result: 'Done: nothing needed changing.',
      costUsd: spec.agent === 'claude' ? 0.21 : null,
      inputTokens: 48_000,
      outputTokens: 1_200,
      turns: 4,
    });
  }, 9000);
  return run;
}

const sampleBackend: Backend = {
  listProjects: async () => structuredClone(projects),
  projectRail: async () => railOf(rail),
  setProjectRail: async (next) => {
    rail = railOf(next);
    const order = rail.flatMap((e) => (e.kind === 'project' ? [e.id] : e.projects));
    projects.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    return structuredClone(rail);
  },
  createProject: async (name, description, several) => {
    const project = {
      id: crypto.randomUUID(),
      name: required(name, 'project name'),
      description,
      createdAt: Date.now(),
      services: [],
      tasks: [],
      website: null,
      icon: null,
      parentFolder: several ?? false,
      path: `/Users/jules/Development/${folderSlug(name)}`,
      banner: null,
      workspace: null,
      team: joinGlobals({ bots: [], members: [] }, bots),
    };
    projects = [...projects, project];
    return structuredClone(project);
  },
  // The picker always "chooses" Halden's folder of repositories: a project of all of them, at their places.
  openProjectFolder: async () => {
    await delay(600);
    const folder = sampleFolderOfRepos();
    const existing = projects.find((p) => p.path === folder.path);
    if (existing) return structuredClone(existing);
    const project = {
      id: crypto.randomUUID(),
      name: 'halden',
      description: '',
      createdAt: Date.now(),
      services: folder.services,
      tasks: [],
      website: null,
      icon: null,
      parentFolder: true,
      path: folder.path,
      banner: null,
      workspace: null,
      team: joinGlobals({ bots: [], members: [] }, bots),
    };
    projects = [...projects, project];
    return structuredClone(project);
  },
  syncProjectRepo: async (projectId) => structuredClone(find(projectId)),
  updateProject: async (id, name, description) =>
    save({ ...find(id), name: required(name, 'project name'), description: description.trim() }),
  deleteProject: async (id) => {
    projects = projects.filter((p) => p.id !== id);
    return null;
  },
  setProjectWebsite: async (projectId, url) => {
    await delay();
    const website = url?.trim() ? new URL(url.includes('://') ? url : `https://${url}`).toString() : null;
    const project = find(projectId);
    return save({ ...project, website, icon: website === project.website ? project.icon : null });
  },
  fetchProjectIcon: async (projectId) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const project = find(projectId);
    return save({ ...project, icon: project.website ? sampleIcon : project.icon });
  },
  pickProjectPath: async (projectId) => save({ ...find(projectId), path: '/Users/jules/dev/halden-store' }),
  setProjectBanner: async (projectId, banner) => save({ ...find(projectId), banner }),
  setProjectLogo: async (projectId, logo) => save({ ...find(projectId), logo }),
  setProjectTabs: async (projectId, layout) => save({ ...find(projectId), tabLayout: layout }),
  setProjectAddons: async (projectId, addons) => save({ ...find(projectId), addons: [...new Set(addons)] }),
  searchCovers: async (query) => {
    await delay();
    return Array.from({ length: query.trim() ? 12 : 0 }, (_, i) => ({
      id: `cover-${i}`,
      title: `${query} ${i + 1}`,
      thumbnail: `https://picsum.photos/seed/${encodeURIComponent(query)}${i}/400/200`,
      url: `https://picsum.photos/seed/${encodeURIComponent(query)}${i}/1920/600`,
      creator: 'Sample Author',
      landingUrl: 'https://openverse.org',
      license: 'CC BY 4.0',
    }));
  },
  repoOverview: async (path) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return isHostedKey(path) ? gitLabOverview(path) : sampleOverview(path);
  },
  profileReadme: async (login) => {
    await delay();
    return sampleProfileReadme(login);
  },
  reposSummary: async (paths) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    return paths.map((p) => (isHostedKey(p) ? gitLabSummary(p) : sampleSummary(p)));
  },
  readImage: async () =>
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="80"><rect width="240" height="80" rx="8" fill="#5e6ad2"/></svg>',
    ),
  readFile: async (_projectId, path) => {
    await delay();
    if (/\.(png|jpe?g|ico|svg)$/.test(path)) {
      return { text: null, size: 2048, binary: true, tooLarge: false, encoding: null, eol: null, stamp: '' };
    }
    const text = sampleText.get(path) ?? sampleSource(path);
    return { text, size: text.length, binary: false, tooLarge: false, encoding: 'utf-8', eol: 'lf', stamp: text };
  },
  // A sample's stamp is its text.
  rereadFile: async (projectId, path, known) => {
    const file = await browserBackend.readFile(projectId, path);
    return known !== null && file.stamp === known ? null : file;
  },
  formatFile: async (_projectId, _path, text) => {
    await delay();
    return { text: text.replace(/[ \t]+$/gm, ''), formatter: 'oxfmt' };
  },
  writeFile: async (_projectId, path, text) => {
    sampleText.set(path, text);
    return text;
  },
  listFiles: async () => sampleFiles.filter((f) => !f.startsWith('node_modules/') && !f.includes('/.next/')),
  chatFile: async (_chatId, path) => {
    await delay();
    const text = sampleSource(path);
    return { text, size: text.length, binary: false, tooLarge: false, encoding: 'utf-8', eol: 'lf', stamp: text };
  },
  chatConfigure: async () => {},
  chatStageFile: async (file) => `/var/folders/ava-drops/${file.name}`,
  machineName: async () => 'Jules’s MacBook Pro',
  // The demo chat's agent while it runs the billing tests; the numbers move a little, as they do live.
  chatProcesses: async () => {
    const jitter = (value: number) => Math.max(0, value * (0.8 + Math.random() * 0.4));
    return [
      { pid: 48213, command: 'claude -p --input-format stream-json', cpu: 4.2, memory: 312e6, elapsed: 754, depth: 0 },
      {
        pid: 48390,
        command: '/bin/zsh -c pnpm test --filter @halden/billing',
        cpu: 0,
        memory: 3.1e6,
        elapsed: 9,
        depth: 1,
      },
      {
        pid: 48391,
        command: 'node /Users/jules/dev/halden-store/node_modules/.bin/vitest run',
        cpu: 62,
        memory: 184e6,
        elapsed: 9,
        depth: 2,
      },
      { pid: 48402, command: 'node vitest/dist/workers/forks.js', cpu: 38, memory: 96e6, elapsed: 7, depth: 3 },
      {
        pid: 48271,
        command: 'npx -y @modelcontextprotocol/server-github',
        cpu: 0.1,
        memory: 41e6,
        elapsed: 750,
        depth: 1,
      },
    ].map((p) => ({ ...p, cpu: jitter(p.cpu), memory: Math.round(jitter(p.memory)) }));
  },
  createEntry: async (_projectId, dir, name) => (dir ? `${dir}/${name}` : name),
  renameEntry: async (_projectId, path, name) => [...path.split('/').slice(0, -1), name].join('/'),
  duplicateEntry: async (_projectId, path) => `${path} copy`,
  pasteEntries: async (_projectId, paths, dir) => paths.map((p) => `${dir}/${p.split('/').pop() ?? p}`),
  trashEntries: async () => {},
  updateImports: async () => [{ path: 'apps/web/src/main.tsx', count: 2 }],
  moveEntries: async () => {},
  projectScripts: async () => [
    { source: 'package.json', name: 'dev', command: 'pnpm run dev', dir: '', detail: 'turbo dev' },
    { source: 'package.json', name: 'build', command: 'pnpm run build', dir: '', detail: 'turbo build' },
    { source: 'apps/web/package.json', name: 'dev', command: 'pnpm run dev', dir: 'apps/web', detail: 'vite' },
    { source: 'Makefile', name: 'deploy', command: 'make deploy', dir: '', detail: 'make deploy' },
  ],
  importFolder: async (_projectId, dir, name) => (dir ? `${dir}/${name}` : name),
  importFile: async (_projectId, dir, name) => (dir ? `${dir}/${name}` : name),
  lintFile: async (_projectId, path) => {
    await delay();
    if (!/\.(tsx?|jsx?)$/.test(path)) return { linters: [], diagnostics: [] };
    return {
      linters: ['oxlint', 'TypeScript'],
      diagnostics: [
        {
          line: 2,
          column: 7,
          endLine: 2,
          endColumn: 12,
          severity: 'warning',
          message: 'Variable is declared but never used.',
          source: 'oxlint eslint(no-unused-vars)',
        },
        {
          line: 4,
          column: 3,
          endLine: 4,
          endColumn: 9,
          severity: 'error',
          message: "Type 'string' is not assignable to type 'number'.",
          source: 'typescript TS2322',
        },
      ],
    };
  },
  lintProject: async () => {
    await new Promise((resolve) => setTimeout(resolve, 900));
    return sampleProblems();
  },
  settingsFile: async () => sampleSettings(),
  iconBackgrounds: async () => sampleBackgrounds,
  generateIconBackground: async (prompt) => {
    await new Promise((r) => setTimeout(r, 1500));
    const hue = Math.floor(Math.random() * 360);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><radialGradient id="g" cx="30%" cy="25%" r="90%"><stop offset="0" stop-color="hsl(${hue} 80% 65%)"/><stop offset="1" stop-color="hsl(${(hue + 80) % 360} 70% 18%)"/></radialGradient></defs><rect width="64" height="64" fill="url(#g)"/></svg>`;
    const made = { id: crypto.randomUUID(), prompt, url: `data:image/svg+xml,${encodeURIComponent(svg)}` };
    sampleBackgrounds = [made, ...sampleBackgrounds];
    return made;
  },
  deleteIconBackground: async (id) => {
    sampleBackgrounds = sampleBackgrounds.filter((b) => b.id !== id);
  },
  setAppIcon: async () => {
    await delay();
  },
  setSetting: async (key, value) => {
    const values = sampleSettings().values;
    if (value === null) delete values[key];
    else values[key] = value;
    localStorage.setItem('ava.sample.settings', JSON.stringify(values));
    localStorage.setItem('ava.sample.settings.modified', String(Date.now()));
    return sampleSettings();
  },
  openSettingsFile: async () => {},
  keybindingsFile: async () => ({ ...sampleKeybindings }),
  openKeybindingsFile: async () => {},
  saveKeybindings: async (entries) => {
    sampleKeybindings = { ...sampleKeybindings, entries, modified: sampleKeybindings.modified + 1 };
    return { ...sampleKeybindings };
  },
  editorKeybindings: async () => {
    await delay();
    return SAMPLE_EDITOR_KEYBINDINGS;
  },
  snippets: async () => ({ snippets: [...sampleSnippets], errors: [] }),
  openSnippets: async () => {},
  importSnippets: async () => {
    await delay();
    const missing = SAMPLE_IMPORTED_SNIPPETS.filter((s) => !sampleSnippets.includes(s));
    sampleSnippets = [...sampleSnippets, ...missing];
    return missing.length > 0 ? 2 : 0;
  },
  customThemes: async () => [...sampleThemes],
  installedThemes: async () => {
    await delay();
    return SAMPLE_INSTALLED_THEMES;
  },
  importTheme: async (file, label) => {
    await delay();
    const theme = sampleImportedTheme(label ?? 'Night Owl', file);
    sampleThemes = [...sampleThemes.filter((t) => t.id !== theme.id), theme];
    return theme;
  },
  removeTheme: async (id) => {
    sampleThemes = sampleThemes.filter((t) => t.id !== id);
  },
  pickThemeFile: async () => '/Users/jules/Downloads/night-owl.json',
  testDiscover: async () => {
    await delay();
    return sampleTestRunners();
  },
  testRun: async (_projectId, runnerId, targets, onOutput) => sampleTestRun(runnerId, targets, onOutput),
  testStop: async () => {},
  ...sampleDebug,
  syncSettings: async () => {},
  listFonts: async () =>
    ['Avenir Next', 'Futura', 'Helvetica Neue', 'Menlo', 'Monaco', 'SF Pro', 'Times New Roman'].map((name) => ({
      name,
      mono: name === 'Menlo' || name === 'Monaco',
    })),
  reduceTransparency: async () => window.matchMedia('(prefers-reduced-transparency: reduce)').matches,
  searchText: async (_projectId, options) => {
    await delay();
    if (!options.query) return { hits: [], truncated: false };
    const flags = options.caseSensitive ? 'g' : 'gi';
    const source = options.regex ? options.query : options.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(options.wholeWord ? `\\b${source}\\b` : source, flags);
    const hits = [];
    for (const path of sampleFiles) {
      if (path.startsWith('node_modules/') || /\.(png|svg)$/.test(path)) continue;
      const lines = (sampleText.get(path) ?? sampleSource(path)).split('\n');
      for (const [i, line] of lines.entries()) {
        pattern.lastIndex = 0;
        const match = pattern.exec(line);
        if (match) hits.push({ path, line: i + 1, column: match.index + 1, text: line });
      }
    }
    return { hits, truncated: false };
  },
  listDir: async (_projectId, path) => {
    await delay();
    const prefix = path ? `${path}/` : '';
    const names = new Map<string, boolean>();
    for (const file of sampleFiles) {
      if (!file.startsWith(prefix)) continue;
      const [name, ...rest] = file.slice(prefix.length).split('/');
      if (name) names.set(name, (names.get(name) ?? false) || rest.length > 0);
    }
    return [...names]
      .map(([name, dir]) => ({ name, path: prefix + name, dir, symlink: false }))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  },
  pickVault: async () => '/Users/jules/Documents/Halden Vault',
  claudeMemories: async () => {
    await delay();
    return structuredClone(claudeMemories.filter((p) => p.files.length > 0));
  },
  importClaudeMemories: async (projectId, paths, remove) => {
    await delay(600);
    const project = claudeMemories.find((p) => p.projectId === projectId);
    const moved = project?.files.filter((f) => paths.includes(f.path)) ?? [];
    if (moved.length === 0) throw new Error('Pick at least one memory.');
    // Moved memories leave the offer: copied (or renamed `.moved`), they are the vault's now.
    claudeMemories = claudeMemories.map((p) =>
      p.projectId === projectId ? { ...p, files: p.files.filter((f) => !paths.includes(f.path)) } : p,
    );
    return {
      notes: moved.map((f) => `${project?.target}/${f.name}`),
      skipped: 0,
      removed: remove ? moved.length : 0,
    };
  },
  limitFallbacks: async (_projectId, agent, account) => {
    await delay(200);
    return sampleFallbacks(agent, account);
  },
  sessionSubagents: async (folder) => {
    await delay(120);
    const found = liveSubagents(folder);
    // As the backend: the last steps only.
    return { ...found, subagents: found.subagents.map((s) => ({ ...s, last: s.last.slice(-6) })) };
  },
  subagentCounts: async (folders) => {
    await delay(80);
    return folders.map((folder) => {
      const { subagents } = liveSubagents(folder);
      return { folder, total: subagents.length, running: subagents.filter((s) => s.status === 'running').length };
    });
  },
  subagentTranscript: async (folder, id) => {
    await delay(150);
    const found = liveSubagents(folder).subagents.find((s) => s.id === id);
    if (!found) throw new Error('This subagent is not in the session’s transcript.');
    return found.last;
  },
  watchSubagents: async () => {},
  unwatchSubagents: async () => {},
  popoutOpen: async (label, _title, spec) => {
    localStorage.setItem(`ava.popout.${label}`, JSON.stringify(spec));
    const opened = window.open(`${window.location.pathname}?window=popout&id=${encodeURIComponent(label)}`, label);
    opened?.focus();
  },
  popoutUpdate: async (label, _title, spec) => {
    localStorage.setItem(`ava.popout.${label}`, JSON.stringify(spec));
    popoutChannel?.postMessage({ type: 'spec', label });
  },
  popoutSpec: async (label) => {
    const saved = localStorage.getItem(`ava.popout.${label}`);
    return saved ? (JSON.parse(saved) as unknown) : null;
  },
  popoutClose: async (label) => {
    popoutChannel?.postMessage({ type: 'close', label });
  },
  popoutFocus: async (label) => {
    window.open('', label)?.focus();
  },
  limitHandover: async (projectId, folder, taskId, from) => {
    await delay(300);
    const project = find(projectId);
    const task = project.tasks.find((t) => t.id === taskId);
    const key = task?.number && project.key ? `${project.key}-${task.number} ` : '';
    // The agent that takes over starts in the folder: the limit is behind it, and the one stopped does not resume.
    setWaiting(folder, false);
    events.push({
      id: events.length + 1000,
      at: Date.now(),
      projectId,
      memberId: null,
      cwd: folder,
      runtime: from,
      kind: 'started',
      detail: null,
      taskId: taskId,
      to: null,
    });
    return [
      task ? `Continue task ${key}"${task.title}".\n\n${task.description}`.trim() : 'Continue the work in this folder.',
      `${AGENT_NAMES[from]} was working on this and hit its usage limit. Its changes are in this folder; do not redo what is done. Read the changes first (git status, git diff), then finish the work.`,
      'What changed so far:\n```\n services/payments/src/intents.ts       | 38 ++++++++++++++++++-----\n services/payments/src/intents.test.ts  | 24 +++++++++++++\n 2 files changed, 54 insertions(+), 8 deletions(-)\n```',
      'Its last message:\n\n> The key is now stored with the intent. Next: a test that replays the same request twice.',
    ].join('\n\n');
  },
  limitStops: async () => limitStops,
  limitResume: async (folder) => {
    await delay(120);
    return setWaiting(folder, true);
  },
  limitResumeCancel: async (folder) => {
    await delay(120);
    return setWaiting(folder, false);
  },
  limitTakeReopens: async () => [],
  projectMemory: async () => {
    await delay();
    const now = Date.now() / 1000;
    const folder = 'projects/halden-store/';
    return {
      folder: `${VAULT}/projects/halden-store`,
      relative: 'projects/halden-store',
      notes: vaultHours
        .filter(([path]) => path.startsWith(folder))
        .map(([path, hours]) => ({
          path: path.slice(folder.length),
          title: path.split('/').pop()?.replace(/\.md$/, '') ?? path,
          modified: now - hours * 3600,
        })),
    };
  },
  readNote: async (_projectId, _vault, path) => sampleNote(`projects/halden-store/${path}`),
  vaultNotes: async () => {
    await delay();
    const now = Date.now() / 1000;
    return vaultHours.map(([path, hours]) => ({
      path,
      title: path.split('/').pop()?.replace(/\.md$/, '') ?? path,
      modified: now - hours * 3600,
    }));
  },
  readVaultNote: async (_vault, path) => sampleNote(path),
  vaultGraph: async () => {
    await delay();
    return sampleGraph();
  },
  vaultSearch: async (_vault, query) => {
    await delay();
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hits: VaultHit[] = [];
    for (const path of Object.keys(sampleNotes)) {
      const title = path.split('/').pop()?.replace(/\.md$/, '') ?? path;
      const line = sampleNote(path)
        .split('\n')
        .find((l) => l.toLowerCase().includes(q));
      if (title.toLowerCase().includes(q)) hits.push({ path, title, snippet: null });
      else if (line) hits.push({ path, title, snippet: line.trim() });
    }
    return hits.slice(0, 40);
  },
  writeVaultNote: async () => {
    await delay();
  },
  writeNote: async () => {
    await delay();
  },
  commitSkill: async () =>
    '# Gitmoji commits\n\n- Subject: `<emoji> <message>`, English, imperative, 50 characters at most.',
  generateCommitMessage: async () => {
    await delay(1400);
    return '💄 checkout: a spinner on the pay button, bank errors in the shopper’s words\n\nThe button keeps its width while paying; a declined card says why, from Stripe’s decline code.';
  },
  inlineEdit: async (_p, _provider, _m, _path, _before, selection, _after, _instruction, onChunk) => {
    const code = demoInlineEdit(selection);
    for (const part of code.match(/[\s\S]{1,12}/g) ?? []) {
      await new Promise((r) => setTimeout(r, 60));
      onChunk(part);
    }
    return code;
  },
  aiProviders: async () => sampleAiProviders,
  aiProviderStatus: async (id) => {
    await delay();
    if (id === 'cursor') return { installed: true, signedIn: true, account: 'you@halden.dev', error: null };
    if (id === 'github-copilot') return { installed: true, signedIn: true, account: 'halden-dev', error: null };
    if (id === 'ollama') return { installed: false, signedIn: null, account: null, error: 'Ollama is not running.' };
    return { installed: true, signedIn: null, account: null, error: null };
  },
  aiSignIn: async (id) =>
    id === 'github-copilot'
      ? { userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', command: {} }
      : null,
  aiSignOut: async () => {},
  aiWarmUp: async () => {},
  copilotInstall: async () => {
    await delay();
  },
  copilotFinishSignIn: async () => {
    await delay();
    return { status: 'OK', user: 'halden-dev' };
  },
  copilotComplete: async (_p, _path, text, line, character) => {
    await delay();
    const current = text.split('\n')[line] ?? '';
    if (current.slice(0, character).trim() === '') return [];
    return [
      { insertText: `${current.slice(0, character)} // suggested by Copilot` },
      { insertText: `${current.slice(0, character)} // another suggestion` },
    ].map((item) => ({
      ...item,
      range: { start: { line, character: 0 }, end: { line, character } },
    }));
  },
  copilotFeedback: async () => {},
  boardMcpUrl: async () => 'http://127.0.0.1:9130/mcp',
  boardMcpHeader: async () => 'X-Ava-Token: 3f9c2a7e5b1d4e8fa06c7d2b9e4f1a3c',
  boardMcpStatus: async (agent) => (agent === 'claude' ? 'outdated' : 'missing'),
  avaMcpServers: async (projectId) => avaServersFor(projectId ? find(projectId) : null),
  boardAccess: async () => ({ ...boardAccess, links: [...boardAccess.links] }),
  setBoardAccess: async (access) => {
    boardAccess = { ...access, links: access.links.filter((l) => l.from !== l.to) };
    return boardAccess;
  },
  avaSkills: async () => {
    await delay();
    return [
      {
        name: 'draft',
        description: "Turn a raw idea into a clean draft task on the project's AVA board.",
        claude: 'current',
        codex: 'missing',
      },
      {
        name: 'ava-board',
        description: "Keep the project's task board in step with your work.",
        claude: 'current',
        codex: 'missing',
      },
      {
        name: 'ava-memory',
        description: "Keep the agents' shared memory in the Obsidian vault up to date.",
        claude: 'outdated',
        codex: 'missing',
      },
    ];
  },
  installAvaSkills: async () => {
    await delay();
  },
  removeAvaSkills: async () => {
    await delay();
  },
  assignPerson: async (projectId, taskId, person) => {
    const project = find(projectId);
    const team = project.team ?? { bots: [], members: [] };
    const people = team.people ?? [];
    const name = required(person.name, 'name');
    const login = person.login?.toLowerCase();
    let found = people.find(
      (p) => (login && p.login?.toLowerCase() === login) || p.name.toLowerCase() === name.toLowerCase(),
    );
    const added = found
      ? []
      : [(found = { id: crypto.randomUUID(), name, login: person.login ?? null, avatarUrl: person.avatarUrl ?? null })];
    const id = found.id;
    return save({
      ...project,
      team: { ...team, people: [...people, ...added] },
      tasks: project.tasks.map((t) =>
        t.id === taskId && !t.assignees?.includes(id) ? { ...t, assignees: [...(t.assignees ?? []), id] } : t,
      ),
    });
  },
  // The demo's tasks already have their people.
  syncTaskPeople: async () => {},
  repoPeople: async () => {
    await delay();
    return [
      { login: 'mara-lindqvist', name: 'Mara Lindqvist', avatarUrl: avatarOf('mara-lindqvist') },
      { login: 'twrobel', name: 'Tomasz Wróbel', avatarUrl: avatarOf('twrobel') },
      { login: 'kai-okafor', name: 'Kai Okafor', avatarUrl: avatarOf('kai-okafor') },
      { login: 'noor-haddad', name: 'Noor Haddad', avatarUrl: avatarOf('noor-haddad') },
      { login: 'sven-aalto', name: null, avatarUrl: avatarOf('sven-aalto') },
    ];
  },
  boardMcpInstall: async () => {
    await delay();
  },
  vaultSyncStatus: async () => ({ git: vaultRemote !== null, remote: vaultRemote, changes: 0, ahead: 0, behind: 0 }),
  vaultSync: async () => {
    await delay();
    return { git: true, remote: vaultRemote, changes: 0, ahead: 0, behind: 0 };
  },
  vaultPublish: async (_vault, name, gitlabHost) => {
    await delay();
    const remote = gitlabHost
      ? `https://${gitlabHost}/${gitLabAccountOf(gitlabHost).login}/${name}`
      : `https://github.com/${account?.login ?? 'you'}/${name}`;
    vaultRemote = remote;
    return { git: true, remote, changes: 0, ahead: 0, behind: 0 };
  },
  codeComplete: async (_model, before) => {
    await delay();
    if (before.endsWith('(')) return 'value)';
    return before.endsWith(' ') ? '' : ' // suggested by the local model';
  },
  gitFetch: async () => {},
  setProjectSetting: async (projectId, key, value) => {
    const project = find(projectId);
    const settings = { ...project.settings };
    if (value === null) delete settings[key];
    else settings[key] = value;
    const next = save({ ...project, settings });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
  },
  trackTime: async () => {},
  companionState: async () => sampleCompanion(),
  setCompanionAva: async (ava) => saveCompanion((c) => ({ ...c, ava })),
  trackCompanionTime: async (day, seconds) => {
    saveCompanion((c) => ({
      ...c,
      time: { ...c.time, [day]: { ...c.time[day], ava: (c.time[day]?.ava ?? 0) + Math.min(seconds, 900) } },
    }));
  },
  sharedState: async (projectId) => {
    const project = find(projectId);
    if (!project.shared) return null;
    return projectId === 'sample-checkout' ? structuredClone(sampleShared) : soloShared(project);
  },
  sharingServer: async () => 'https://sync.halden.dev',
  // Signed in to Halden's server already; any other one signs in at the second poll.
  syncSignIn: async (_server, provider) => {
    await delay();
    return provider === 'gitlab'
      ? {
          handle: 'sample',
          userCode: 'KQ7P-M2XD',
          verificationUri: 'https://gitlab.com/oauth/device?user_code=KQ7P-M2XD',
          interval: 2,
          provider: 'gitlab',
        }
      : {
          handle: 'sample',
          userCode: 'WDJB-MJHT',
          verificationUri: 'https://github.com/login/device',
          interval: 2,
          provider: 'github',
        };
  },
  // Halden's server takes GitLab accounts too (its platform team is on gitlab.com).
  syncSignInProviders: async (server) => ({
    github: true,
    gitlab: server.includes('halden') ? 'gitlab.com' : null,
  }),
  syncSignInPoll: async (server) => {
    await delay();
    if (!samplePolled.has(server)) {
      samplePolled.add(server);
      return null;
    }
    sampleSyncSessions.add(server.replace(/\/+$/, ''));
    return 'jules';
  },
  syncSession: async (server) => (sampleSyncSessions.has(server.replace(/\/+$/, '')) ? 'jules' : null),
  syncSignOut: async (server) => {
    sampleSyncSessions.delete(server.replace(/\/+$/, ''));
    samplePolled.delete(server);
  },
  shareProject: async (projectId, server = 'https://sync.halden.dev') => {
    const next = save({ ...find(projectId), shared: { server: server.replace(/\/+$/, ''), id: projectId } });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
    return next;
  },
  // Tidewater's team board lets the user in at once and offers to copy the local board's open tasks; any other link
  // waits for an owner.
  joinShared: async (link) => {
    await delay();
    const [server = '', id = ''] = link.trim().split('/join/');
    if (!/^https?:\/\//.test(server) || !id) throw new Error('This is not a shared project’s link.');
    const sharedId = id.replace(/\/+$/, '');
    if (sharedId !== 'tidewater-team') {
      if (!samplePending.some((j) => j.server === server && j.id === sharedId))
        samplePending = [...samplePending, { server, id: sharedId, at: Date.now() }];
      return { access: 'requested', project: null, localCopy: null, warning: null };
    }
    const local = find('sample-tidewater');
    sampleJoined.add(sharedId);
    samplePending = samplePending.filter((j) => j.id !== sharedId);
    const joined: Project = {
      ...structuredClone(local),
      id: 'sample-tidewater-team',
      shared: { server, id: sharedId },
      createdAt: Date.now(),
      tasks: [],
      views: [],
    };
    projects = [...projects.filter((p) => p.id !== joined.id), joined];
    const openTasks = local.tasks.filter((t) => !isDone(local, t.status) && !t.archived && t.parentId === null).length;
    return {
      access: 'joined',
      project: structuredClone(joined),
      localCopy: { projectId: local.id, name: local.name, openTasks },
      warning: null,
    };
  },
  copyOpenTasks: async (from, to) => {
    const source = find(from);
    const open = source.tasks.filter((t) => !isDone(source, t.status) && !t.archived && t.parentId === null);
    const copies = open.map((t) => ({ ...structuredClone(t), id: crypto.randomUUID() }));
    return save({ ...find(to), tasks: [...find(to).tasks, ...copies] });
  },
  pendingJoins: async () => structuredClone(samplePending),
  cancelJoin: async (server, id) => {
    samplePending = samplePending.filter((j) => !(j.server === server && j.id === id));
  },
  // Tidewater's repository has a shared project the user is not in yet: the discovery banner.
  sharedForRepo: async (projectId) =>
    projectId === 'sample-tidewater'
      ? [
          {
            id: 'tidewater-team',
            name: 'Tidewater',
            repo: 'halden/tidewater',
            access: sharedAccess('tidewater-team'),
            link: 'https://sync.halden.dev/join/tidewater-team',
          },
        ]
      : [],
  setSharedMember: async (projectId, login, role) => {
    const members = sampleShared.members.filter((m) => m.login !== login);
    sampleShared = {
      ...sampleShared,
      members: role ? [...members, { login, role }].sort((a, b) => a.login.localeCompare(b.login)) : members,
      requests: sampleShared.requests.filter((r) => r.login !== login),
    };
    sharedChanged(projectId);
  },
  declineSharedRequest: async (projectId, login) => {
    sampleShared = { ...sampleShared, requests: sampleShared.requests.filter((r) => r.login !== login) };
    sharedChanged(projectId);
  },
  setSharedAutoAccept: async (projectId, on) => {
    sampleShared = { ...sampleShared, autoAccept: on };
    sharedChanged(projectId);
  },
  forceRelease: async (projectId, taskId) => {
    sampleShared = { ...sampleShared, claims: sampleShared.claims.filter((c) => c.taskId !== taskId) };
    sharedChanged(projectId);
  },
  resolveSharedConflict: async (projectId, taskId) => {
    sampleShared = {
      ...sampleShared,
      refused: sampleShared.refused.filter((r) => !r.conflict || (taskId !== null && r.taskId !== taskId)),
    };
    sharedChanged(projectId);
  },
  leaveShared: async (projectId) => {
    projects = projects.filter((p) => p.id !== projectId);
    window.dispatchEvent(new CustomEvent('ava-sample-shared', { detail: { kind: 'removed', projectId } }));
  },
  // In a browser there is no desktop: the companion stays in the page.
  companionWindow: async () => {},
  companionHit: async () => {},
  projectVersions: async () => ['v0.5.0', 'v0.4.0', 'v0.3.2'],
  projectReleases: async (projectId) => {
    await delay();
    return sampleReleases(find(projectId));
  },
  appBranchBuilds: async () => [
    {
      branch: 'feat/dark-board',
      version: '0.3.0-dev.12',
      publishedAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
      url: 'https://github.com/TheoBIET/AVA-Code/releases',
    },
    {
      branch: 'fix/terminal-paste',
      version: '0.3.0-dev.9',
      publishedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      url: 'https://github.com/TheoBIET/AVA-Code/releases',
    },
  ],
  appReleases: async () => AVA_RELEASES.map((r) => ({ ...r })),
  // A Mac without whisper.cpp nor a model, until "Set up" is pressed: the set-up pill shows the whole flow.
  sttStatus: async () => ({
    program: sampleStt.program ? '/opt/homebrew/bin/whisper-cli' : null,
    models: [
      { id: 'base', sizeMb: 148, detail: 'Quick, fine for short English notes.', downloaded: sampleStt.base },
      { id: 'small', sizeMb: 488, detail: 'Better in French and other languages.', downloaded: false },
      {
        id: 'large-v3-turbo-q5_0',
        sizeMb: 574,
        detail: 'The most accurate, still quick on Apple silicon.',
        downloaded: false,
      },
    ],
  }),
  sttInstall: async () => {
    sampleStt.program = true;
  },
  sttSetupWhisper: async (onLine) => {
    for (const line of [
      'Fetching downloads for: whisper-cpp',
      'Downloading https://ghcr.io/v2/homebrew/core/whisper-cpp/manifests/1.8.2',
      'Pouring whisper-cpp--1.8.2.arm64_sequoia.bottle.tar.gz',
      '/opt/homebrew/Cellar/whisper-cpp/1.8.2: 48 files, 6.1MB',
    ]) {
      await new Promise((r) => setTimeout(r, 450));
      onLine(line);
    }
    sampleStt.program = true;
  },
  sttDownload: async (model, onProgress) => {
    for (let i = 1; i <= 10; i++) {
      await new Promise((r) => setTimeout(r, 300));
      onProgress(i * 10, 100);
    }
    if (model === 'base') sampleStt.base = true;
  },
  sttTranscribe: async () => 'Sample dictated text.',
  // YAML's server is missing until installed, as on a fresh Mac (the others stay quiet: the status line keeps its room).
  lspStart: async (_projectId, path) => {
    const ready = (name: string, language: string, languageId: string) => ({
      kind: 'ready' as const,
      id: `${name}:/Users/jules/dev/halden-store`,
      name,
      rootUri: 'file:///Users/jules/dev/halden-store',
      fileUri: `file:///Users/jules/dev/halden-store/${path}`,
      languageId,
      language,
      initializationOptions: null,
      settings: null,
    });
    if (!/\.ya?ml$/.test(path)) return { kind: 'none' };
    if (installedServers.has('yaml')) return ready('yaml-language-server', 'yaml', 'yaml');
    return {
      kind: 'missing',
      name: 'yaml-language-server',
      language: 'yaml',
      label: 'YAML',
      plan: { how: 'npm: yaml-language-server', blocked: null },
    };
  },
  lspApplyEdit: async (_projectId, operations) => {
    const root = '/Users/jules/dev/halden-store/';
    for (const op of operations) {
      if (op.kind !== 'edit' || !op.path.startsWith(root)) continue;
      const path = op.path.slice(root.length);
      sampleText.set(path, applyTextEdits(sampleText.get(path) ?? sampleSource(path), op.edits));
    }
  },
  lspInstall: async (language) => {
    await new Promise((resolve) => setTimeout(resolve, 2200));
    installedServers.add(language);
  },
  workspaceSettings: async () => ({}),
  editorConfig: async () => ({
    indentStyle: null,
    indentSize: null,
    tabWidth: null,
    insertFinalNewline: null,
    trimTrailingWhitespace: null,
  }),
  scmStatus: async (projectId) => {
    await delay();
    const project = find(projectId);
    const cloned = clones(project);
    // A parent folder with no clone yet is no repository.
    if (project.parentFolder && cloned.length === 0) return null;
    // A multi-repo session: its member in focus, below the session's folder.
    const group = project.sessionGroups?.find((g) => g.path === project.workspace);
    const members = group
      ? cloned.filter((s) => project.sessions?.some((m) => m.groupId === group.id && m.serviceId === s.id))
      : [];
    if (cloned.length < 2 || (project.workspace && !group)) return structuredClone(sampleScm);
    // A project of several repositories: the focused clone's changes, below its folder.
    const focused = group
      ? (members.find((s) => s.id === group.focus) ?? members[0])
      : (cloned.find((s) => s.id === project.repoFocus) ?? cloned[0]);
    const dir = lastFolder(focused?.folder ?? '');
    const changes: Record<string, [string, string][]> = {
      'tidewater-app': [
        ['src/screens/Booking.tsx', 'M'],
        ['src/sync/queue.ts', 'U'],
      ],
      'bookings-api': [['src/routes/sync.ts', 'M']],
    };
    return {
      branch: group?.branch ?? 'main',
      upstream: group ? null : 'origin/main',
      ahead: group ? 2 : 0,
      behind: dir === 'bookings-api' ? 1 : 0,
      hasCommits: true,
      staged: [],
      changes: (changes[dir] ?? []).map(([path, letter]) => ({ path: `${dir}/${path}`, letter, from: null })),
      conflicts: [],
      repo: focused?.name ?? null,
    };
  },
  scmStage: async (_projectId, paths) => {
    const moved = [...sampleScm.changes, ...sampleScm.conflicts].filter((c) => paths.includes(c.path));
    sampleScm.changes = sampleScm.changes.filter((c) => !paths.includes(c.path));
    sampleScm.conflicts = sampleScm.conflicts.filter((c) => !paths.includes(c.path));
    for (const change of moved) {
      sampleScm.staged = sampleScm.staged.filter((c) => c.path !== change.path);
      sampleScm.staged.push({ ...change, letter: { U: 'A', C: 'M' }[change.letter] ?? change.letter });
    }
  },
  scmUnstage: async (_projectId, paths) => {
    const moved = sampleScm.staged.filter((c) => paths.includes(c.path));
    sampleScm.staged = sampleScm.staged.filter((c) => !paths.includes(c.path));
    for (const change of moved) {
      if (sampleScm.changes.some((c) => c.path === change.path)) continue;
      sampleScm.changes.push({ ...change, letter: change.letter === 'A' ? 'U' : change.letter });
    }
  },
  scmDiscard: async (_projectId, paths) => {
    sampleScm.changes = sampleScm.changes.filter((c) => !paths.includes(c.path));
  },
  scmShow: async (_projectId, path, index) => {
    await delay();
    return sampleShow(path, index);
  },
  scmBase: async (_projectId, path) => sampleBase(path),
  scmBlame: async (_projectId, path, line) => sampleBlame(path, line),
  scmStageChanges: async (_projectId, path, changes, text, unstage) => {
    await delay();
    const staged = sampleStage(path, changes, text, unstage);
    const saved = sampleText.get(path) ?? sampleSource(path);
    // Every change staged: the file leaves the unstaged list; some: it is in both.
    if (staged === saved) sampleScm.changes = sampleScm.changes.filter((c) => c.path !== path);
    else if (!sampleScm.changes.some((c) => c.path === path)) sampleScm.changes.push({ path, letter: 'M', from: null });
    if (staged === sampleShow(path, false)) sampleScm.staged = sampleScm.staged.filter((c) => c.path !== path);
    else if (!sampleScm.staged.some((c) => c.path === path)) sampleScm.staged.push({ path, letter: 'M', from: null });
  },
  scmFileLog: async (_projectId, path) => {
    await delay();
    return sampleFileLog(path);
  },
  scmGraph: async () => {
    await delay();
    return sampleCommitGraph();
  },
  scmCommitFiles: async (_projectId, hash) => {
    await delay();
    return sampleCommitFiles(hash);
  },
  scmShowAt: async (_projectId, path, rev) => {
    await delay();
    return sampleShowAt(path, rev, sampleText.get(path) ?? sampleSource(path));
  },
  scmMergeSides: async (_projectId, path) => {
    await delay();
    return sampleMergeSides(sampleTexts[path] ?? sampleText.get(path) ?? '');
  },
  scmCommit: async (_projectId, _message, _amend, all) => {
    await delay();
    if (all) sampleScm.changes = [];
    sampleScm.staged = [];
    sampleScm.ahead += 1;
    return 'a1b2c3d';
  },
  scmSync: async (_projectId, action) => {
    await delay();
    if (action !== 'fetch') sampleScm.ahead = 0;
    if (action === 'pull' || action === 'sync') sampleScm.behind = 0;
  },
  scmBranches: async () => [
    { name: 'stripe-elements', current: true, remote: false },
    { name: 'main', current: false, remote: false },
    { name: 'origin/main', current: false, remote: true },
    { name: 'origin/fix/tax', current: false, remote: true },
  ],
  scmCheckout: async (_projectId, name) => {
    sampleScm.branch = name.replace(/^origin\//, '');
  },
  gitStatus: async () => ({
    branch: 'stripe-elements',
    files: {
      'apps/web/src/checkout/CheckoutForm.tsx': 'M',
      'apps/web/src/checkout/pay.ts': 'M',
      'packages/ui/src/button.tsx': 'A',
      'apps/web/src/checkout/CouponField.tsx': 'U',
      'apps/web/src/checkout/stripe.ts': 'C',
      'docs/old.md': 'D',
    },
    ignored: ['node_modules/', '.env', 'apps/web/.next/'],
  }),
  openInEditor: async () => {},
  openWithDefault: async () => {},
  openInTerminal: async () => {},
  preferredEditor: async () => 'Cursor',
  clearProjectPath: async (projectId) => save({ ...find(projectId), path: null }),
  projectSkills: async (projectId) => {
    await delay();
    const project = find(projectId);
    if (!project.path) return { from: 'none', repo: null, skills: [], error: null };
    return {
      from: 'local',
      repo: null,
      error: null,
      skills: [
        lockedSkill('agent-browser', 'vercel-labs/agent-browser'),
        lockedSkill('frontend-design', 'anthropics/skills'),
        lockedSkill('vercel-react-best-practices', 'vercel-labs/agent-skills'),
        lockedSkill('shady-helper', 'someone/skills'),
      ],
    };
  },
  skillLeaderboard: async (board) => {
    await delay();
    const hits = [...sampleHits].sort((a, b) => b.installs - a.installs);
    if (board === 'hot') return hits.reverse().map((h, i) => ({ ...h, change: 40 - i * 5 }));
    return hits.map((h) => ({
      ...h,
      isOfficial: h.source.startsWith('vercel-labs') || h.source.startsWith('anthropics'),
    }));
  },
  searchSkills: async (query) => {
    await delay();
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return sampleHits.filter((h) => h.name.includes(q) || h.source.includes(q));
  },
  skillAudit: async (source, skill) => {
    await delay();
    return { url: `https://skills.sh/${source}/${skill}`, audits: sampleAudits(skill) };
  },
  addSkill: async () => {},
  removeSkill: async () => {},
  projectMcp: async (projectId) => {
    await delay();
    if (!find(projectId).path) return { from: 'none', repo: null, servers: [], error: null };
    return { from: 'local', repo: null, error: null, servers: [...sampleMcp] };
  },
  searchMcp: async (query) => {
    await delay();
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return sampleMcpHits.filter((h) => `${h.id} ${h.title} ${h.description}`.toLowerCase().includes(q));
  },
  addMcp: async (_projectId, key, config) => {
    const field = (name: string): unknown =>
      typeof config === 'object' && config !== null ? Object.entries(config).find(([k]) => k === name)?.[1] : undefined;
    const text = (name: string) => {
      const value = field(name);
      return typeof value === 'string' ? value : null;
    };
    const args = field('args');
    sampleMcp.push({
      name: key,
      transport: text('type') ?? 'stdio',
      command: text('command'),
      args: Array.isArray(args) ? args.filter((a): a is string => typeof a === 'string') : [],
      url: text('url'),
      env: [],
      headers: [],
      findings: [],
      config,
    });
  },
  removeMcp: async (_projectId, key) => {
    const at = sampleMcp.findIndex((s) => s.name === key);
    if (at >= 0) sampleMcp.splice(at, 1);
  },
  homeChats: async () => structuredClone(homeChats),
  homeChatSave: async (chat) => {
    homeChats = [chat, ...homeChats.filter((c) => c.id !== chat.id)].sort((a, b) => b.updatedAt - a.updatedAt);
    return structuredClone(homeChats);
  },
  homeChatDelete: async (id) => {
    homeChats = homeChats.filter((c) => c.id !== id);
    return structuredClone(homeChats);
  },
  listBots: async () => structuredClone(bots),
  canDrawBotAvatar: async () => agents.agents.some((a) => a.kind === 'codex' && a.path !== null),
  drawBotAvatar: async (name) => {
    required(name, 'bot name');
    // Codex takes about a minute; the demo, a few seconds.
    await delay(4000);
    return SAMPLE_DRAWN_AVATAR;
  },
  saveBot: async (input) => {
    const existing = bots.find((b) => b.id === input.id);
    const bot = botFrom(input, existing);
    bots = existing ? bots.map((b) => (b.id === bot.id ? bot : b)) : [...bots, bot];
    if (!existing) joinEveryProject();
    return structuredClone(bots);
  },
  deleteBot: async (botId) => {
    dropMembers(botId);
    bots = bots.filter((b) => b.id !== botId);
    return structuredClone(bots);
  },
  saveProjectBot: async (projectId, input) => {
    const project = find(projectId);
    const team = project.team ?? { bots: [], members: [] };
    const existing = team.bots.find((b) => b.id === input.id);
    const bot = botFrom(input, existing);
    const list = existing ? team.bots.map((b) => (b.id === bot.id ? bot : b)) : [...team.bots, bot];
    return save({ ...project, team: { ...team, bots: list } });
  },
  deleteProjectBot: async (projectId, botId) => {
    dropMembers(botId);
    const project = find(projectId);
    const team = project.team ?? { bots: [], members: [] };
    return save({ ...project, team: { ...team, bots: team.bots.filter((b) => b.id !== botId) } });
  },
  addMember: async (projectId, botId, runtime) => {
    const project = find(projectId);
    const team = project.team ?? { bots: [], members: [] };
    const bot = [...team.bots, ...bots].find((b) => b.id === botId);
    if (!bot) throw new Error('This bot is not available to this project.');
    const off = team.members.find((m) => m.botId === botId && !m.enabled);
    if (off) {
      const members = team.members.map((m) => (m.id === off.id ? { ...m, enabled: true } : m));
      return save({ ...project, team: { ...team, members } });
    }
    if (team.members.some((m) => m.botId === botId)) throw new Error(`${bot.name} is already in the team.`);
    const member = {
      id: crypto.randomUUID(),
      botId,
      runtime,
      model: null,
      instructions: '',
      autonomy: 'ask' as const,
      enabled: true,
      createdAt: Date.now(),
    };
    return save({ ...project, team: { ...team, members: [...team.members, member] } });
  },
  saveMember: async (projectId, fields) => {
    const project = find(projectId);
    const team = project.team ?? { bots: [], members: [] };
    const members = team.members.map((m) => (m.id === fields.id ? { ...m, ...fields } : m));
    return save({ ...project, team: { ...team, members } });
  },
  saveTeamChart: async (projectId, chart) => {
    const project = find(projectId);
    const team = project.team ?? { bots: [], members: [] };
    // One manager each, as the backend keeps it.
    const links = chart.links.filter(
      (l, i) => l.report !== l.manager && !chart.links.slice(i + 1).some((x) => x.report === l.report),
    );
    return save({ ...project, team: { ...team, chart: { ...chart, links } } });
  },
  deleteMember: async (projectId, memberId) => {
    const project = find(projectId);
    const team = project.team ?? { bots: [], members: [] };
    // A global bot is turned off, not taken out.
    const global = team.members.find((m) => m.id === memberId && bots.some((b) => b.id === m.botId));
    if (global) {
      const members = team.members.map((m) => (m.id === memberId ? { ...m, enabled: false } : m));
      return save({ ...project, team: { ...team, members } });
    }
    return save({
      ...project,
      team: {
        ...team,
        members: team.members.filter((m) => m.id !== memberId),
        chart: team.chart && withoutNode(team.chart, memberId),
      },
      tasks: project.tasks.map((t) => ({ ...t, assignees: t.assignees?.filter((a) => a !== memberId) })),
    });
  },
  projectMessages: async (projectId) => structuredClone(messages.filter((m) => m.projectId === projectId)),
  sendMessage: async (projectId, to, body, taskId) => {
    messages = [
      ...messages,
      {
        id: crypto.randomUUID(),
        projectId,
        at: Date.now(),
        from: 'you',
        to,
        kind: 'message',
        taskId,
        body: required(body, 'message'),
        readBy: ['you'],
      },
    ];
    return structuredClone(messages.filter((m) => m.projectId === projectId));
  },
  readMessages: async (projectId) => {
    messages = messages.map((m) =>
      m.projectId === projectId && !m.readBy.includes('you') ? { ...m, readBy: [...m.readBy, 'you'] } : m,
    );
  },
  memberMemory: async (projectId, memberId) => {
    const project = find(projectId);
    const member = project.team?.members.find((m) => m.id === memberId);
    const bot = member && [...(project.team?.bots ?? []), ...bots].find((b) => b.id === member.botId);
    if (!bot) return null;
    const vault = '/Users/jules/Documents/Halden vault';
    const slug = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const global = bots.some((b) => b.id === bot.id);
    return {
      vault,
      bot: global ? `${vault}/agents/${bot.slug}` : null,
      project: `${vault}/projects/${slug}`,
      member: `${vault}/projects/${slug}/agents/${bot.slug}`,
    };
  },
  agentEvents: async (projectId, memberId, limit = 200) =>
    events
      .filter((e) => (!projectId || e.projectId === projectId) && (!memberId || e.memberId === memberId))
      .slice(-limit),
  memberStates: async () => deriveStates(events),
  inbox: async () => sampleInboxNow(),
  inboxSnooze: async (id, until) => {
    inboxSnoozed.set(id, until);
    return sampleInboxNow();
  },
  inboxWake: async (id) => {
    inboxSnoozed.delete(id);
    return sampleInboxNow();
  },
  inboxDismiss: async (id) => {
    if (id.startsWith('ask:')) throw new Error('An agent waits on this ask: skip it instead.');
    inboxSnoozed.delete(id);
    inboxDismissed.add(id);
    return sampleInboxNow();
  },
  askReply: async (id, reply) => settleAsk(id, 'answered', reply),
  askSkip: async (id, note) => settleAsk(id, 'skipped', null, note),
  inboxAlert: async () => {},
  ciStatus: async () => structuredClone(pulls),
  ciRefresh: async () => {},
  pullView: async (url) => structuredClone(pullView(url)),
  pullReview: async (url, verdict, body) => {
    const pull = pullView(url);
    if (pull.mine && pull.provider === 'github') {
      throw new Error('This is your pull request: GitHub does not let its author review it.');
    }
    if (verdict === 'requestChanges' && !body.trim()) throw new Error('Say what to change: GitHub needs a comment.');
    await new Promise((r) => setTimeout(r, 400));
    pull.reviews = [
      ...pull.reviews.filter((r) => r.author !== pull.viewer),
      {
        author: pull.viewer,
        state: verdict === 'approve' ? 'APPROVED' : 'CHANGES_REQUESTED',
        submittedAt: new Date().toISOString(),
      },
    ];
    pull.reviewDecision = verdict === 'approve' ? 'APPROVED' : 'CHANGES_REQUESTED';
    pull.requested = pull.requested.filter((r) => r !== pull.viewer);
    if (verdict === 'approve') pull.mergeState = 'CLEAN';
    // The email worker's project asks for two approvals: the user's is the second.
    if (
      pull.provider === 'gitlab' &&
      verdict === 'approve' &&
      pull.reviews.filter((r) => r.state === 'APPROVED').length < 2
    ) {
      pull.reviewDecision = 'REVIEW_REQUIRED';
      pull.mergeState = 'BLOCKED';
    }
    return structuredClone(pull);
  },
  pullMerge: async (url, _method, options) => {
    const pull = pullView(url);
    await new Promise((r) => setTimeout(r, 400));
    if (options?.auto) {
      if (!pull.autoMergeAllowed)
        throw new Error('This repository does not allow auto-merge: turn it on in its settings on GitHub.');
      pull.autoMerge = true;
    } else if (pull.mergeQueue) pull.inMergeQueue = true;
    else {
      pull.state = 'merged';
      pull.headExists = !options?.deleteBranch;
    }
    return structuredClone(pull);
  },
  pullAutoMergeOff: async (url) => {
    const pull = pullView(url);
    await delay(300);
    pull.autoMerge = false;
    return structuredClone(pull);
  },
  pullSetDraft: async (url, draft) => {
    const pull = pullView(url);
    await delay(300);
    pull.draft = draft;
    return structuredClone(pull);
  },
  pullDeleteBranch: async (url) => {
    const pull = pullView(url);
    if (pull.state === 'open') throw new Error('It is still open: merge or close it first.');
    await delay(300);
    pull.headExists = false;
    return structuredClone(pull);
  },
  pullFiles: async (url) => {
    const pull = pullView(url);
    await delay(350);
    return {
      baseSha: '5f0c2a9d1e7b3c4a8f6e2d0b9a7c5e3f1d8b6a4c',
      headSha: '2be81f4c90d1a7e3b5c9d2f4e6a8c0b1d3f5e7a9',
      startSha: '5f0c2a9d1e7b3c4a8f6e2d0b9a7c5e3f1d8b6a4c',
      files: samplePullFiles(pull),
    };
  },
  pullFileTexts: async (url, file) => {
    await delay(200);
    return { ...samplePullFileTexts(pullView(url), file.path), binary: false, tooLarge: false };
  },
  pullCommits: async (url) => {
    await delay(250);
    return samplePullCommits(pullView(url));
  },
  pullDiscussion: async (url) => {
    await delay(250);
    return structuredClone(discussionOf(url));
  },
  pullComment: async (url, body) => {
    const pull = pullView(url);
    if (!body.trim()) throw new Error('Write something first.');
    await delay(300);
    discussionOf(url).comments.push(myComment(pull, body));
    return structuredClone(discussionOf(url));
  },
  pullThreadStart: async (url, place, body) => {
    const pull = pullView(url);
    if (!body.trim()) throw new Error('Write something first.');
    await delay(300);
    discussionOf(url).threads.push({
      id: crypto.randomUUID(),
      path: place.path,
      line: place.line,
      oldLine: place.line === null ? place.oldLine : null,
      resolved: false,
      resolvable: true,
      outdated: false,
      comments: [myComment(pull, body)],
    });
    return structuredClone(discussionOf(url));
  },
  pullThreadReply: async (url, threadId, body) => {
    const pull = pullView(url);
    if (!body.trim()) throw new Error('Write something first.');
    await delay(300);
    discussionOf(url)
      .threads.find((t) => t.id === threadId)
      ?.comments.push(myComment(pull, body));
    return structuredClone(discussionOf(url));
  },
  pullThreadResolve: async (url, threadId, resolved) => {
    await delay(250);
    const thread = discussionOf(url).threads.find((t) => t.id === threadId);
    if (thread) thread.resolved = resolved;
    return structuredClone(discussionOf(url));
  },
  pullPipelines: async (url) => {
    await delay(400);
    return structuredClone(pipelinesOf(url));
  },
  pullJobLog: async (url, jobId) => {
    await delay(300);
    const job = pipelinesOf(url)
      .flatMap((p) => p.jobs)
      .find((j) => j.id === jobId);
    if (!job) throw new Error('This is not a job of this pull request.');
    return sampleJobLog(pullView(url), job);
  },
  pullPipelineAction: async (url, pipelineId, action) => {
    await delay(300);
    const pipeline = pipelinesOf(url).find((p) => p.id === pipelineId);
    if (pipeline) {
      const running = action === 'retry';
      pipeline.state = running ? 'pending' : 'skipped';
      const cancelled = pullView(url).provider === 'gitlab' ? 'canceled' : 'cancelled';
      pipeline.status = running ? 'running' : cancelled;
      pipeline.canRetry = !running;
      pipeline.canCancel = running;
      for (const job of pipeline.jobs) {
        if (running ? job.state === 'failing' : job.state === 'pending') {
          job.state = running ? 'pending' : 'skipped';
          job.status = pipeline.status;
          job.canRetry = !running;
        }
      }
    }
    return structuredClone(pipelinesOf(url));
  },
  pullJobAction: async (url, jobId, action) => {
    await delay(300);
    const job = pipelinesOf(url)
      .flatMap((p) => p.jobs)
      .find((j) => j.id === jobId);
    if (job) {
      const running = action !== 'cancel';
      job.state = running ? 'pending' : 'skipped';
      job.status = running ? 'running' : 'canceled';
      job.canRetry = !running;
      job.canPlay = false;
      job.canCancel = running && pullView(url).provider === 'gitlab';
      job.startedAt = new Date().toISOString();
      job.completedAt = null;
    }
    return structuredClone(pipelinesOf(url));
  },
  ciFixPlan: async (url) => {
    await delay(700);
    const pull = pulls.find((p) => p.url === url);
    if (!pull) throw new Error('AVA has not read this pull request’s checks yet.');
    const folder = `${SESSIONS}/halden-store/${pull.branch}`;
    return { url, sha: pull.headSha, prompt: sampleFixPrompt(pull), folder };
  },
  ciFixSent: async (url, sha) => {
    pulls.find((p) => p.url === url)?.fixes.push({ sha, at: Date.now(), auto: false });
  },
  ciFixRun: async (url, prompt) => {
    const pull = pulls.find((p) => p.url === url);
    if (!pull) throw new Error('This pull request is not watched.');
    pull.fixes.push({ sha: pull.headSha, at: Date.now(), auto: false });
    const run = demoRun(
      { projectId: pull.projectId, taskId: pull.taskId, automationId: null, title: `Fix CI on ${pullLabel(pull)}` },
      { ...defaultSpec(false), agent: 'codex', place: 'session', access: 'full', prompt },
    );
    return { ...run, cwd: `${SESSIONS}/halden-store/${pull.branch}`, branch: pull.branch };
  },
  projectSessions: async (projectId) => {
    await delay();
    const project = find(projectId);
    const cloned = clones(project);
    if (cloned.length > 1) {
      const repos = cloned.map((s) => ({
        serviceId: s.id,
        name: s.name,
        path: s.folder ?? '',
        hasCommits: true,
        branch: 'main',
        branches: ['main', 'develop'],
        root: `${SESSIONS}/${lastFolder(s.folder ?? '')}`,
      }));
      return {
        repository: true,
        hasCommits: true,
        branch: 'main',
        defaultBranch: 'main',
        branches: repos[0]?.branches ?? [],
        root: repos[0]?.root ?? SESSIONS,
        sessions: sessionsOf(project),
        repos,
      };
    }
    return {
      repository: project.path !== null,
      hasCommits: true,
      branch: 'main',
      defaultBranch: 'main',
      branches: ['main', 'release/2.5', ...sessionsOf(project).flatMap((s) => (s.branch ? [s.branch] : []))],
      root: `${SESSIONS}/${project.path?.split('/').pop() ?? 'project'}`,
      sessions: sessionsOf(project),
    };
  },
  createSession: async (projectId, session) => {
    await delay();
    const project = find(projectId);
    const task = project.tasks.find((t) => t.id === session.taskId);
    // Several repositories (asked for, or the task's): one multi-repo session, a worktree of each in one folder.
    const several = clones(project).filter((s) =>
      (session.serviceIds ?? (session.serviceId ? [] : (task?.serviceIds ?? []))).includes(s.id),
    );
    if (several.length > 1) {
      const name = session.name.trim() || task?.title || 'session';
      const branch = folderSlug(name) || 'session';
      const id = crypto.randomUUID();
      const path = `${SESSIONS}/${lastFolder(project.path ?? 'project')}/${branch}`;
      const members: Session[] = several.map((s) => ({
        id: crypto.randomUUID(),
        name: lastFolder(s.folder ?? s.name),
        path: `${path}/${lastFolder(s.folder ?? s.name)}`,
        branch,
        base: session.bases?.[s.id] ?? 'main',
        createdAt: Date.now(),
        taskId: null,
        agent: null,
        serviceId: s.id,
        changes: 0,
        ahead: 0,
        behind: 0,
        lastCommit: { subject: 'Merge pull request #57', time: Date.now() - 26 * 3600_000 },
        state: 'active',
        missing: false,
      }));
      const first = members[0];
      if (!first) throw new Error('Pick the repositories of the session.');
      sessionsOf(project).unshift({
        ...first,
        id,
        name,
        path,
        base: null,
        taskId: session.taskId,
        agent: session.agent,
        memberId: session.memberId ?? null,
        origin: session.memberId ? 'member' : 'user',
        serviceId: null,
        focus: several[0]?.id ?? null,
        members,
      });
      save({
        ...project,
        sessionGroups: [
          ...(project.sessionGroups ?? []),
          {
            id,
            name,
            path,
            branch,
            createdAt: Date.now(),
            taskId: session.taskId,
            agent: session.agent,
            focus: several[0]?.id ?? null,
          },
        ],
        sessions: [
          ...(project.sessions ?? []),
          ...members.map((m) => ({ path: m.path, serviceId: m.serviceId ?? null, groupId: id })),
        ],
      });
      return id;
    }
    // The repository asked for, else the task's service's, else the first: its sessions folder.
    const cloned = clones(project);
    const target =
      cloned.find((s) => s.id === session.serviceId) ??
      cloned.find((s) => task?.serviceIds.includes(s.id)) ??
      (cloned.length > 1 ? cloned[0] : undefined);
    const folder = target?.folder ? lastFolder(target.folder) : (project.path?.split('/').pop() ?? 'project');
    const name = session.name.trim() || task?.title || 'session';
    const branch = folderSlug(name) || 'session';
    const id = crypto.randomUUID();
    sessionsOf(find(projectId)).unshift({
      id,
      name,
      path: `${SESSIONS}/${folder}/${branch}`,
      branch,
      base: session.base ?? 'main',
      createdAt: Date.now(),
      taskId: session.taskId,
      agent: session.agent,
      memberId: session.memberId ?? null,
      origin: session.memberId ? 'member' : 'user',
      serviceId: target?.id ?? null,
      changes: 0,
      ahead: 0,
      behind: 0,
      lastCommit: { subject: 'Saved carts', time: Date.now() - 2 * 3600_000 },
      state: 'active',
      missing: false,
    });
    return id;
  },
  codexConversation: async () => null,
  sessionAgent: async () => {},
  openSession: async () => {},
  setWorkspace: async (projectId, path) => save({ ...find(projectId), workspace: path }),
  importSessions: async (projectId, paths) => {
    await delay();
    for (const s of sessionsOf(find(projectId))) if (paths.includes(s.path)) s.id = crypto.randomUUID();
  },
  moveWorktreesIntoAva: async (projectId) => {
    await delay();
    const moved: MoveReport['moved'] = [];
    for (const s of sessionsOf(find(projectId))) {
      if (!s.misplaced) continue;
      const to = `${SESSIONS}/${lastFolder(find(projectId).path ?? 'project')}/${lastFolder(s.path)}`;
      moved.push({ name: s.name, from: s.path, to });
      s.path = to;
      s.misplaced = false;
    }
    return { moved, skipped: [] };
  },
  renameSession: async (projectId, path, name) => {
    const session = sessionsOf(find(projectId)).find((s) => s.path === path);
    if (session) session.name = name.trim();
  },
  sessionIsolation: async (path) => {
    await delay(250);
    return demoIsolation(path);
  },
  setSessionGoal: async (projectId, path, text, agent, maxTurns) => {
    await delay(200);
    const session = sessionsOf(find(projectId)).find((s) => s.path === path);
    if (!session) throw new Error('This session is not one AVA keeps.');
    const native = (agent ?? session.agent) === 'claude';
    const goal: SessionGoal = {
      text: text.trim(),
      native,
      agent: agent ?? session.agent,
      setAt: Date.now(),
      turns: 0,
      maxTurns: maxTurns ?? 8,
      status: 'active',
      last: null,
      updatedAt: Date.now(),
    };
    session.goal = goal;
    const prompt = native
      ? `/goal ${goal.text}`
      : `Goal for this session: ${goal.text}. Work toward it until it is fully met. When it is, end your reply with GOAL MET.`;
    return { goal, prompt };
  },
  clearSessionGoal: async (projectId, path) => {
    const session = sessionsOf(find(projectId)).find((s) => s.path === path);
    const native = session?.goal?.native && session.goal.status === 'active';
    if (session) session.goal = null;
    return native ? '/goal clear' : null;
  },
  sessionGoalTurn: async () => null,
  sessionAside: async (projectId, path, question, agent) => {
    await delay(300);
    const session = Object.values(sampleSessions)
      .flat()
      .find((s) => s.path === path);
    const run: Run = {
      ...demoRun(
        { projectId, taskId: null, automationId: null, title: question.trim() },
        {
          ...defaultSpec(false),
          agent: agent ?? (session?.agent === 'codex' ? 'codex' : 'claude'),
          place: 'session',
          access: 'readOnly',
          prompt: question,
        },
      ),
      cwd: path,
      branch: session?.branch ?? null,
      aside: path,
    };
    demoRuns = demoRuns.map((r) => (r.id === run.id ? run : r));
    // A quicker, believable answer than a whole run's.
    setTimeout(() => {
      demoRuns = demoRuns.map((r) =>
        r.id === run.id
          ? {
              ...r,
              status: 'done',
              endedAt: Date.now(),
              result: asideAnswer(question, session?.name ?? 'this session'),
              costUsd: r.agent === 'claude' ? 0.03 : null,
              turns: 2,
            }
          : r,
      );
    }, 3500);
    return run;
  },
  sessionAsides: async (path) => demoRuns.filter((r) => r.aside === path),
  mcpSharing: async (projectId) => {
    await delay(200);
    const project = find(projectId);
    if (!project.path) return { servers: [], sessions: 0 };
    const sessions = 1 + sessionsOf(project).filter((s) => s.id !== null && !s.missing).length;
    return {
      sessions,
      servers: sampleMcp
        .filter((m) => m.transport === 'stdio')
        .map((m) => {
          const shared = sharedMcp.has(`${projectId}/${m.name}`);
          return {
            name: m.name,
            shared,
            running: shared,
            pid: shared ? 71_204 + m.name.length : null,
            clients: shared ? 4 : 0,
            stateful: /playwright|browser|puppeteer|shell/.test(`${m.name} ${m.args.join(' ')}`),
          };
        }),
    };
  },
  setMcpShared: async (projectId, name, shared) => {
    await delay(200);
    if (shared) sharedMcp.add(`${projectId}/${name}`);
    else sharedMcp.delete(`${projectId}/${name}`);
  },
  removeSession: async (projectId, path) => {
    const project = find(projectId);
    const sessions = sessionsOf(project);
    const at = sessions.findIndex((s) => s.path === path);
    if (at >= 0) sessions.splice(at, 1);
    const group = project.sessionGroups?.find((g) => g.path === path);
    if (group)
      save({
        ...project,
        workspace: project.workspace === path ? null : project.workspace,
        sessionGroups: project.sessionGroups?.filter((g) => g !== group),
        sessions: project.sessions?.filter((m) => m.groupId !== group.id),
      });
  },
  addSessionRepo: async (projectId, path, serviceId, base) => {
    await delay();
    const project = find(projectId);
    const tile = sessionsOf(project).find((s) => s.path === path);
    const group = project.sessionGroups?.find((g) => g.path === path);
    const service = clones(project).find((s) => s.id === serviceId);
    if (!tile?.members || !group || !service) throw new Error('This multi-repo session is not in AVA anymore.');
    if (tile.members.some((m) => m.serviceId === serviceId))
      throw new Error('This repository is in the session already.');
    const folder = lastFolder(service.folder ?? service.name);
    const first = tile.members[0];
    if (!first) throw new Error('This multi-repo session has no repository left.');
    const member: Session = {
      ...first,
      id: crypto.randomUUID(),
      name: folder,
      path: `${path}/${folder}`,
      base: base ?? 'main',
      serviceId,
      changes: 0,
      ahead: 0,
      behind: 0,
    };
    Object.assign(tile, regroup({ ...tile, members: [...tile.members, member] }));
    save({
      ...project,
      sessions: [...(project.sessions ?? []), { path: member.path, serviceId, groupId: group.id }],
    });
  },
  removeSessionRepo: async (projectId, path, memberPath) => {
    await delay();
    const project = find(projectId);
    const tile = sessionsOf(project).find((s) => s.path === path);
    if (!tile?.members) throw new Error('This multi-repo session is not in AVA anymore.');
    if (tile.members.length < 2)
      throw new Error('A session keeps one repository at least: remove the session instead.');
    // Its links go with it: a library dropped is undone in its consumers.
    const gone = tile.members.find((m) => m.path === memberPath)?.name;
    Object.assign(
      tile,
      regroup({
        ...tile,
        members: tile.members.filter((m) => m.path !== memberPath),
        links: tile.links?.filter(
          (l) => l.library !== gone && l.consumer !== gone && !l.consumer.startsWith(`${gone}/`),
        ),
      }),
    );
    save({ ...project, sessions: project.sessions?.filter((m) => m.path !== memberPath) });
  },
  addService: async (projectId, name, repoUrl) => {
    const project = find(projectId);
    return save({ ...project, services: [...project.services, newService(name, repoUrl)] });
  },
  addServices: async (projectId, services) => {
    const project = find(projectId);
    return save({ ...project, services: [...project.services, ...services.map((s) => newService(s.name, s.repoUrl))] });
  },
  updateService: async (projectId, serviceId, name, repoUrl) => {
    const project = find(projectId);
    const services = project.services.map((s) =>
      s.id === serviceId ? { ...s, name: required(name, 'service name'), repo: repo(repoUrl) } : s,
    );
    return save({ ...project, services });
  },
  setServiceIcon: async (projectId, serviceId, icon) => {
    const project = find(projectId);
    return save({ ...project, services: project.services.map((s) => (s.id === serviceId ? { ...s, icon } : s)) });
  },
  removeService: async (projectId, serviceId) => {
    const project = find(projectId);
    const removed = new Set(
      project.services.filter((s) => s.id === serviceId || s.parentId === serviceId).map((s) => s.id),
    );
    const tasks = project.tasks.map((t) => {
      const serviceIds = t.serviceIds.filter((id) => !removed.has(id));
      return { ...t, serviceIds, serviceId: serviceIds[0] ?? null };
    });
    return save({ ...project, services: project.services.filter((s) => !removed.has(s.id)), tasks });
  },
  inspectService: async (projectId, serviceId) => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const project = find(projectId);
    const services = project.services.map((s) =>
      s.id === serviceId && s.repo?.provider === 'github'
        ? { ...s, ...sampleInspection(s), inspectedAt: Date.now() }
        : s,
    );
    if (!services.some((s) => s.id === serviceId && s.inspectedAt)) {
      throw new Error('Only GitHub repositories can be read for now.');
    }
    return save({ ...project, services });
  },
  splitService: async (projectId, serviceId, paths) => {
    await delay();
    const project = find(projectId);
    const parent = project.services.find((s) => s.id === serviceId);
    if (!parent?.workspace) throw new Error('This service is not a monorepo.');
    const existing = new Set(project.services.filter((s) => s.parentId === serviceId).map((s) => s.path));
    const added: Service[] = parent.workspace.packages
      .filter((m) => paths.includes(m.path) && !existing.has(m.path))
      .map((m) => ({
        ...newService(m.name?.split('/').pop() ?? m.path, parent.repo?.url ?? ''),
        parentId: serviceId,
        path: m.path,
        manifest: m,
        inspectedAt: parent.inspectedAt,
      }));
    const last = project.services.map((s) => s.id === serviceId || s.parentId === serviceId).lastIndexOf(true);
    const services = [...project.services];
    services.splice(last + 1, 0, ...added);
    return save({ ...project, services });
  },
  createTask: async (
    projectId,
    {
      title,
      parentId,
      status,
      serviceId,
      priority,
      version,
      type,
      description,
      tags,
      assignees,
      size,
      properties,
      sprintId,
    },
  ) => {
    const project = find(projectId);
    const parent = project.tasks.find((t) => t.id === parentId);
    if (parent && depth(project.tasks, parent.id) >= MAX_TASK_DEPTH)
      throw new Error(`Sub-tasks go ${MAX_TASK_DEPTH} levels deep at most.`);
    const created = {
      ...task(
        crypto.randomUUID(),
        required(title, 'task title'),
        status ?? firstOf(project, 'todo'),
        serviceId || parent?.serviceId || null,
      ),
      parentId: parent?.id ?? null,
      number: Math.max(0, ...project.tasks.map((t) => t.number ?? 0)) + 1,
      priority: priority ?? null,
      version: version ?? null,
      type: type ?? 'feature',
      description: description ?? '',
      assignees: assignees ?? [],
      size: size ?? null,
      ...(!serviceId && parent ? { serviceIds: parent.serviceIds, serviceId: parent.serviceId } : {}),
      // A sub-task is about what its parent is about, as the backend has it (`tasks::create`).
      tags: tags?.length ? tags : (parent?.tags ?? []),
      properties: properties && Object.keys(properties).length ? properties : (parent?.properties ?? {}),
      // Its parent's sprint unless it says otherwise and that sprint is still open (`tasks::create`).
      sprintId:
        sprintId ??
        (parent?.sprintId && project.sprints?.list.some((s) => s.id === parent.sprintId && s.state !== 'closed')
          ? parent.sprintId
          : null),
    };
    return save({ ...project, tasks: [...project.tasks, staffed(project, created)] });
  },
  updateTask: async (projectId, taskId, fields) => {
    const project = find(projectId);
    // A task given to a bot: the project's orchestrator starts it there, unless it already has a session open (the
    // member's own start assigns it too).
    const before = project.tasks.find((t) => t.id === taskId)?.assignees ?? [];
    for (const id of fields.assignees ?? []) {
      if (before.includes(id) || !project.team?.members.some((m) => m.id === id && m.enabled)) continue;
      window.setTimeout(
        () => queueRun({ projectId, memberId: id, taskId, action: 'start', by: 'Orchestrator', unlessRunning: true }),
        1500,
      );
    }
    const tasks = project.tasks.map((t) =>
      t.id === taskId
        ? staffed(project, {
            ...t,
            ...fields,
            ...pullsOf(t, fields),
            serviceId: fields.serviceIds[0] ?? null,
            title: required(fields.title, 'task title'),
            description: fields.description.trim(),
            activity: [...(t.activity ?? []), ...changesOf(project, t, fields)],
          })
        : t,
    );
    return save({ ...project, tasks });
  },
  addTaskComment: async (projectId, taskId, body) => {
    const project = find(projectId);
    const comment = { id: crypto.randomUUID(), author: 'you', body: required(body, 'comment'), createdAt: Date.now() };
    const tasks = project.tasks.map((t) =>
      t.id === taskId
        ? {
            ...t,
            comments: [...(t.comments ?? []), comment],
            activity: [...(t.activity ?? []), { at: Date.now(), actor: 'you', action: 'commented' }],
          }
        : t,
    );
    return save({ ...project, tasks });
  },
  deleteTaskComment: async (projectId, taskId, commentId) => {
    const project = find(projectId);
    const tasks = project.tasks.map((t) =>
      t.id === taskId ? { ...t, comments: (t.comments ?? []).filter((c) => c.id !== commentId) } : t,
    );
    return save({ ...project, tasks });
  },
  moveTask: async (projectId, taskId, status, beforeId) => {
    const project = find(projectId);
    const moved = project.tasks.find((t) => t.id === taskId);
    if (!moved) throw new Error('Not found: it may have been deleted.');
    const tasks = project.tasks.filter((t) => t.id !== taskId);
    const at = beforeId === null ? tasks.length : tasks.findIndex((t) => t.id === beforeId);
    tasks.splice(
      at,
      0,
      staffed(project, {
        ...moved,
        status,
        activity: [...(moved.activity ?? []), ...changesOf(project, moved, { status })],
      }),
    );
    return save({ ...project, tasks });
  },
  setWorkflow: async (projectId, given, moves) => {
    const project = find(projectId);
    const columns: WorkflowColumn[] = [];
    for (const column of given) {
      const name = required(column.name, 'column name');
      const id = column.id.trim() || columnId(name, columns);
      if (columns.some((c) => c.id.toLowerCase() === id.toLowerCase()))
        throw new Error(`Two columns have the id “${id}”.`);
      if (columns.some((c) => c.name.toLowerCase() === name.toLowerCase()))
        throw new Error(`Two columns are named “${name}”.`);
      columns.push({ ...column, id, name });
    }
    for (const { id } of COLUMN_KINDS)
      if (!columns.some((c) => c.category === id))
        throw new Error(`A board keeps at least one ${id} column: hide it rather than delete it.`);
    const first = (category: string) =>
      (columns.find((c) => c.category === category && !c.hidden) ?? columns.find((c) => c.category === category))?.id ??
      'todo';
    const tasks = project.tasks.map((t) => {
      if (columns.some((c) => c.id === t.status)) return t;
      const to = moves[t.status] ?? first(columnOf(project, t.status).category);
      return {
        ...t,
        status: to,
        activity: [
          ...(t.activity ?? []),
          { at: Date.now(), actor: 'you', action: 'status' as const, from: t.status, to },
        ],
      };
    });
    const same =
      columns.length === DEFAULT_WORKFLOW.length &&
      columns.every((c, i) => {
        const d = DEFAULT_WORKFLOW[i];
        return (
          d !== undefined && c.id === d.id && c.name === d.name && c.category === d.category && !c.colour && !c.hidden
        );
      });
    const next = save({ ...project, tasks, workflow: same ? undefined : columns });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
    return next;
  },
  setProperties: async (projectId, given) => {
    const project = find(projectId);
    const newId = () => crypto.randomUUID().replaceAll('-', '').slice(0, 8);
    const properties: Property[] = [];
    for (const property of given) {
      const name = required(property.name, 'property name');
      if (properties.some((p) => p.name.toLowerCase() === name.toLowerCase()))
        throw new Error(`Two properties are named “${name}”.`);
      const options: PropertyOption[] = [];
      for (const option of property.options) {
        const optionName = required(option.name, 'option name');
        if (options.some((o) => o.name.toLowerCase() === optionName.toLowerCase()))
          throw new Error(`${name} has two options named “${optionName}”.`);
        options.push({ ...option, id: option.id.trim() || newId(), name: optionName });
      }
      properties.push({ ...property, id: property.id.trim() || newId(), name, options });
    }
    const draft = { ...project, properties };
    const tasks = project.tasks.map((t) => ({ ...t, properties: knownValues(draft, t.properties) }));
    const services = project.services.map((s) => ({ ...s, properties: knownValues(draft, s.properties) }));
    const next = save({ ...draft, tasks, services, properties: properties.length ? properties : undefined });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
    return next;
  },
  setServiceProperties: async (projectId, serviceId, values) => {
    const project = find(projectId);
    const services = project.services.map((s) =>
      s.id === serviceId ? { ...s, properties: knownValues(project, values) } : s,
    );
    return save({ ...project, services });
  },
  setSprintsEnabled: async (projectId, enabled) => {
    const project = find(projectId);
    const next = save({ ...project, sprints: { list: project.sprints?.list ?? [], enabled } });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
    return next;
  },
  saveSprint: async (projectId, given) => {
    const project = find(projectId);
    const problem = sprintProblem(project, given);
    if (problem) throw new Error(problem);
    const list = project.sprints?.list ?? [];
    const sprint = { ...given, name: given.name.trim(), goal: given.goal.trim() };
    const next = save({
      ...project,
      sprints: {
        enabled: project.sprints?.enabled ?? true,
        list: given.id
          ? list.map((s) =>
              s.id === given.id
                ? {
                    ...s,
                    name: sprint.name,
                    start: sprint.start,
                    end: sprint.end,
                    goal: sprint.goal,
                    capacity: sprint.capacity,
                  }
                : s,
            )
          : [...list, { ...sprint, id: crypto.randomUUID().slice(0, 8), state: 'planned' as const, result: null }],
      },
    });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
    return next;
  },
  startSprint: async (projectId, sprintId) => {
    const project = find(projectId);
    const list = project.sprints?.list ?? [];
    const running = list.find((s) => s.state === 'active' && s.id !== sprintId);
    if (running) throw new Error(`${running.name} is still running: close it first.`);
    const scope = project.tasks
      .filter((t) => !t.archived && t.sprintId === sprintId)
      .reduce((n, t) => n + pointsOf(t.size), 0);
    const next = save({
      ...project,
      sprints: {
        enabled: project.sprints?.enabled ?? true,
        list: list.map((s) =>
          s.id === sprintId && s.state === 'planned'
            ? { ...s, state: 'active' as const, startedAt: Date.now(), committed: scope }
            : s,
        ),
      },
    });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
    return next;
  },
  closeSprint: async (projectId, sprintId, rollover) => {
    const next = save(closedIn(find(projectId), sprintId, rollover, today()));
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
    return next;
  },
  deleteSprint: async (projectId, sprintId) => {
    const project = find(projectId);
    const list = project.sprints?.list ?? [];
    const tasks = project.tasks.map((t) => (t.sprintId === sprintId ? { ...t, sprintId: null } : t));
    const next = save({
      ...project,
      tasks,
      sprints: { enabled: project.sprints?.enabled ?? true, list: list.filter((s) => s.id !== sprintId) },
    });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
    return next;
  },
  saveTaskView: async (projectId, view) => {
    const project = find(projectId);
    const views = project.views ?? [];
    const next = views.some((v) => v.id === view.id)
      ? views.map((v) => (v.id === view.id ? view : v))
      : [...views, view];
    return save({ ...project, views: next });
  },
  deleteTaskView: async (projectId, viewId) => {
    const project = find(projectId);
    return save({ ...project, views: (project.views ?? []).filter((v) => v.id !== viewId) });
  },
  deleteTask: async (projectId, taskId) => {
    const project = find(projectId);
    const doomed = new Set([taskId, ...descendants(project.tasks, taskId)]);
    const tasks = project.tasks
      .filter((t) => !doomed.has(t.id))
      .map((t) =>
        t.blockedBy?.some((b) => doomed.has(b)) ? { ...t, blockedBy: t.blockedBy.filter((b) => !doomed.has(b)) } : t,
      );
    return save({ ...project, tasks });
  },
  // The Rust side (annotate.rs) groups several pages and quotes code with backticks; one page is enough here.
  annotationsMessage: async (annotations) => {
    const first = annotations[0];
    if (!first) return '';
    const items = annotations.map((a, i) => {
      const tag = `${a.tag}${
        a.elementId
          ? `#${a.elementId}`
          : a.classes
              .slice(0, 3)
              .map((c) => `.${c}`)
              .join('')
      }`;
      const element = `${a.component ? `<${a.component}> ` : ''}\`${tag}\`${a.text ? ` "${a.text}"` : ''}`;
      const lines = [`${i + 1}. ${a.note}`, `   - Element: ${element}`, `   - Selector: \`${a.selector}\``];
      if (a.source) lines.push(`   - Source: \`${a.source}\``);
      lines.push(`   - Box: ${a.rect.width}×${a.rect.height} at ${a.rect.x}, ${a.rect.y} (page pixels)`);
      return lines.join('\n');
    });
    const page = first.title ? `${first.url} (${first.title})` : first.url;
    return `Changes to make, picked on ${page} in AVA's browser:\n\n${items.join('\n\n')}\n`;
  },
  agentsOverview: async () => {
    await delay();
    return structuredClone(agents);
  },
  agentModels: async (kind) => {
    await delay();
    return [...(AGENT_MODELS[kind] ?? [])];
  },
  addAgentAccount: async (kind, label) => {
    const list = agents.agents.find((a) => a.kind === kind);
    list?.accounts.push({
      id: crypto.randomUUID(),
      kind,
      label: required(label, 'account name'),
      home: `/Users/jules/Library/Application Support/dev.theobiet.ava/agent-accounts/${kind}/new`,
      isDefault: false,
      active: false,
      signedIn: false,
      email: null,
      plan: null,
      organization: null,
      quota: null,
    });
    return null;
  },
  agentSignIn: async () => null,
  openAgent: async () => null,
  setActiveAgent: async (kind, accountId) => {
    for (const a of agents.agents.find((x) => x.kind === kind)?.accounts ?? []) a.active = a.id === accountId;
    return null;
  },
  removeAgentAccount: async (accountId) => {
    for (const agent of agents.agents) agent.accounts = agent.accounts.filter((a) => a.id !== accountId);
    return null;
  },
  enableClaudeQuota: async () => {
    agents = { ...agents, claudeQuotaTracking: { enabled: true, wrapsPrevious: false } };
    return null;
  },
  disableClaudeQuota: async () => {
    agents = { ...agents, claudeQuotaTracking: { enabled: false, wrapsPrevious: false } };
    return null;
  },
  keepAwakeStatus: async () => keepAwake,
  setKeepAwake: async (mode) => {
    keepAwake = { mode, active: mode === 'on' };
    return keepAwake;
  },
  // Halden's Mac: agents and dictation work; Full Disk Access still off (Safari bookmarks stay locked).
  wslStatus: async (): Promise<WslStatus> => ({ active: false, distro: null, home: null, mirrored: false }),
  wslDistros: async (): Promise<WslDistros> => ({ names: ['Ubuntu-24.04', 'Debian'], default: 'Ubuntu-24.04' }),
  macosPermissions: async (): Promise<MacosPermission[]> => [
    { id: 'accessibility', status: 'granted' },
    { id: 'screenRecording', status: 'granted' },
    { id: 'microphone', status: 'granted' },
    { id: 'fullDiskAccess', status: 'notGranted' },
    { id: 'automation', status: 'unknown' },
  ],
  openMacosPermission: async () => {},
  cliUpdates: async () => [
    { kind: 'codex', name: 'Codex', current: '0.169.0', latest: '0.174.0' },
    { kind: 'kilo', name: 'Kilo', current: '7.0.46', latest: '7.0.52' },
    { kind: 'opencode', name: 'OpenCode', current: '1.19.6', latest: '1.19.9' },
    { kind: 'claude', name: 'Claude Code', current: '2.1.339', latest: '2.1.352' },
  ],
  cliUpdate: async () => {},
  resources: async () => {
    // A slow drift plus a little noise, so the task manager's charts move believably.
    const t = Date.now() / 1000;
    const wobble = (phase = 0) =>
      1 + Math.sin(t / 23 + phase) * 0.06 + Math.sin(t / 5 + phase * 3) * 0.015 + (Math.random() - 0.5) * 0.02;
    return {
      totalMemory: 24 * 2 ** 30,
      app: { cpu: 1.2 * wobble(9) + Math.max(0, Math.sin(t / 7)) * 2, memory: 182e6 * wobble(9) },
      agents: sampleAgents.map((agent, i) => ({
        pid: 66_792 + i * 311,
        kind: agent.kind,
        cwd: agent.cwd,
        folder: agent.cwd,
        load: {
          cpu: agent.cpu * wobble(i) * (1 + Math.max(0, Math.sin(t / 5 + i * 2)) * 0.8),
          memory: agent.memory * wobble(i),
        },
        processes: 6 + i * 5,
        elapsed: agent.elapsed,
        // Each agent's own copy of the project's stdio MCP servers, unless the project shares them.
        mcp: agent.cwd.includes('/halden-store/')
          ? DEMO_MCP.filter(([name]) => !sharedMcp.has(`sample-checkout/${name}`)).map(([name, memory], j) => ({
              pid: 66_800 + i * 311 + j,
              name,
              load: { cpu: 0.2 * wobble(i + j), memory: memory * wobble(i + j) },
              processes: name === 'playwright' ? 3 : 2,
            }))
          : [],
      })),
      sharedMcp: DEMO_MCP.filter(([name]) => sharedMcp.has(`sample-checkout/${name}`)).map(([name, memory], j) => ({
        projectId: 'sample-checkout',
        name,
        pid: 71_204 + name.length,
        clients: 4,
        load: { cpu: 0.3 * wobble(j), memory: memory * 1.2 * wobble(j) },
      })),
    };
  },
  watchdogStatus: async () => watchdogStatus(),
  watchdogAdmit: async (projectId, label) => {
    const dog = demoWatchdog;
    const ticket = ++dog.next;
    if (dog.level === 'critical' || dog.queue.length) {
      dog.queue.push({ ticket, label, projectId, since: Date.now() });
      return { ticket, queued: true };
    }
    dog.admitted.push(ticket);
    return { ticket, queued: false };
  },
  watchdogStartAnyway: async (ticket) => {
    const dog = demoWatchdog;
    if (dog.queue.some((w) => w.ticket === ticket)) {
      dog.queue = dog.queue.filter((w) => w.ticket !== ticket);
      dog.admitted.push(ticket);
    }
    return watchdogStatus();
  },
  watchdogCancel: async (ticket) => {
    demoWatchdog.queue = demoWatchdog.queue.filter((w) => w.ticket !== ticket);
    return watchdogStatus();
  },
  stopAgentProcess: async () => {},
  listRuns: async (projectId) =>
    demoRuns.filter((r) => !r.aside && (projectId === null || r.projectId === projectId)).reverse(),
  listDelegations: async (projectId) => {
    const list = demoDelegations.filter((d) => projectId === null || d.projectId === projectId);
    return structuredClone({ delegations: list, stats: delegationStats(list) });
  },
  cancelDelegation: async (id) => {
    changeDelegation(id, (d) => ({ ...d, status: 'cancelled', endedAt: Date.now(), reason: 'Cancelled by you.' }));
  },
  verifyDelegation: async (id) => {
    changeDelegation(id, (d) => ({ ...d, status: 'verifying' }));
  },
  approveDelegation: async (id) => {
    changeDelegation(id, (d) => ({ ...d, status: 'queued', handoffs: 0, reason: null, pausedAt: null }));
  },
  startRun: async (projectId, taskId, title, spec) =>
    demoRun({ projectId, taskId, automationId: null, title: title || 'Run' }, spec),
  cancelRun: async (id) => {
    demoRuns = demoRuns.map((r) =>
      r.id === id && (r.status === 'queued' || r.status === 'running')
        ? { ...r, status: 'cancelled', endedAt: Date.now() }
        : r,
    );
  },
  runTranscript: async (id) => {
    await delay(200);
    const run = demoRuns.find((r) => r.id === id);
    if (!run) throw new Error('This run is gone.');
    return sampleTranscript(run);
  },
  listAutomations: async (projectId) =>
    demoAutomations
      .filter((a) => projectId === null || a.projectId === projectId)
      .sort((a, b) => Number(a.projectId !== null) - Number(b.projectId !== null))
      .map(automationView),
  saveAutomation: async (input) => {
    if (!input.name.trim()) throw new Error('Name the automation.');
    const runs = input.runAgent ?? true;
    if (runs && !input.action.prompt.trim()) throw new Error('Say what the agent should do.');
    if (!runs && !input.boardActions?.length)
      throw new Error('Pick what it does: a change on the board, an agent’s run, or both.');
    const existing = input.id ? demoAutomations.find((a) => a.id === input.id) : undefined;
    const saved: AutomationRecord = existing
      ? { ...existing, ...input, id: existing.id, name: input.name.trim() }
      : { ...input, id: `auto-${Date.now()}`, createdAt: Date.now(), lastFired: null, builtin: null };
    demoAutomations = existing
      ? demoAutomations.map((a) => (a.id === saved.id ? saved : a))
      : [...demoAutomations, saved];
    return saved;
  },
  setAutomationEnabled: async (id, enabled) => {
    demoAutomations = demoAutomations.map((a) =>
      a.id === id ? { ...a, enabled, lastFired: enabled && !a.enabled ? Date.now() : a.lastFired } : a,
    );
  },
  deleteAutomation: async (id) => {
    demoAutomations = demoAutomations.filter((a) => a.id !== id);
  },
  runAutomationNow: async (id, taskId) => {
    const automation = demoAutomations.find((a) => a.id === id);
    if (!automation) throw new Error('This automation is gone.');
    if (automation.runAgent === false)
      throw new Error('A workflow rule answers the board’s and the forge’s events: it has no run to start by hand.');
    return demoRun(
      { projectId: automation.projectId, automationId: id, taskId, title: automation.name },
      automation.action,
    );
  },
  designSharpness: async () => {},
  designCaptureDone: async () => {},
  designCanvasOpen: async (projectId) => designCanvases.open(designRoot(projectId)),
  designCanvasApply: async (projectId, root, label, changes) =>
    designCanvases.apply(shownDesignRoot(projectId, root), 'you', label, changes),
  designCanvasUndo: async (projectId, root) => designCanvases.undo(shownDesignRoot(projectId, root)),
  designCanvasRedo: async (projectId, root) => designCanvases.redo(shownDesignRoot(projectId, root)),
  designCanvasRefresh: async (projectId) => designCanvases.open(designRoot(projectId)),
  // The demo's pages have no code to write in.
  designSourceFind: async () => [],
  designSourceWrite: async () => {
    throw new Error('The demo’s pages have no code.');
  },
  designCanvasHistory: async (projectId) => designCanvases.history(designRoot(projectId)),
  designFrameAdd: async (projectId, root, spec) =>
    designCanvases.addFrame(shownDesignRoot(projectId, root), spec).state,
  designMediaSave: async (projectId, kind, bytes, meta) => designMedia.save(designRoot(projectId), kind, bytes, meta),
  designMediaUrl: async (projectId, file) => designMedia.url(designRoot(projectId), file),
  designPickImage: async () => null,
  designAssetFromPath: async () => {
    throw new Error('Only in the AVA Code app.');
  },
  designExportPng: async (_bytes, name) => `${HOME}/Downloads/${name || 'Design'}.png`,
  designServerConfig: async (projectId) => designConfigs.get(projectId) ?? { command: 'pnpm dev', dir: '', url: null },
  designServerSetConfig: async (projectId, config) => {
    designConfigs.set(projectId, structuredClone(config));
  },
  designServerStart: async (projectId) => {
    const folder = designRoot(projectId);
    const config = designConfigs.get(projectId) ?? { command: 'pnpm dev', dir: '', url: null };
    // The dev server's terminal opens as in the app; its frames show the demo pages.
    browserDesignEvents.run.emit({ projectId, folder, command: config.command, dir: config.dir, action: 'start' });
    return setDesignServer({ ...demoServer(folder), command: config.command });
  },
  designServerStop: async (projectId) => setDesignServer(stoppedServer(designRoot(projectId))),
  designServerStatus: async (projectId) => designServer(projectId),
  automationTemplates: async () =>
    TEMPLATE_ORDER.flatMap((id) => {
      const text = Object.entries(TEMPLATE_FILES).find(([path]) => path.endsWith(`/${id}.md`))?.[1];
      const template = text ? parseTemplate(id, text) : null;
      return template ? [template] : [];
    }),
  listeningPorts: async () => [
    port(1430, 'node', '[::1]:1430', '/Users/jules/dev/halden-store'),
    port(3000, 'node', '*:3000', '/Users/jules/dev/halden-store'),
    port(8080, 'payments-api', '127.0.0.1:8080', '/Users/jules/dev/halden-store/services/payments'),
    port(5000, 'ControlCenter', '*:5000', null),
    port(7000, 'ControlCenter', '*:7000', null),
    port(49152, 'rapportd', '*:49152', null),
  ],
  usageReport: async (days) => {
    await delay();
    const today = new Date();
    return {
      days: Array.from({ length: days }, (_, i) => {
        const d = new Date(today);
        d.setDate(today.getDate() - (days - 1 - i));
        const weekend = d.getDay() === 0 || d.getDay() === 6;
        // Scaled so the days add up to about the totals below.
        const wave = (Math.sin(i / 2.3) + 1.4) * (weekend ? 5 : 23);
        // Today alone reads as a plausible day, not a scaled average.
        if (days === 1) return { date: d.toISOString().slice(0, 10), claude: 14.27, codex: 3.42 };
        return { date: d.toISOString().slice(0, 10), claude: wave, codex: weekend ? 0 : wave * 0.18 };
      }),
      totals: usageGroup('total', null, days / 4),
      sessions: days * 4,
      byModel: [
        usageGroup('claude-opus-5-5', 'claude', days / 6),
        usageGroup('gpt-6-astra', 'codex', days / 30),
        usageGroup('claude-haiku-5-5', 'claude', days / 300),
      ],
      byFolder: [
        usageGroup('/Users/jules/dev/halden-store', null, days / 8),
        usageGroup('/Users/jules/dev/tidewater', null, days / 12),
        usageGroup('/Users/jules/dev/atlas', null, days / 60),
      ],
      byAccount: [usageGroup('claude-default', 'claude', days / 5), usageGroup('codex-default', 'codex', days / 30)],
      unpricedModels: [],
    };
  },
  gitHubAccount: async () => account,
  gitHubCliStatus: async () => {
    await delay();
    return 'ready';
  },
  railwayStatus: async () => {
    await delay();
    return 'ready';
  },
  railwayProjects: async () => {
    await delay();
    return [
      { id: 'rw-halden-store', name: 'halden-store' },
      { id: 'rw-halden-docs', name: 'halden-docs' },
      { id: 'rw-tidewater', name: 'tidewater-api' },
    ];
  },
  railwayOverview: async () => {
    await delay();
    return sampleRailway();
  },
  railwayUsage: async (_id, environmentId) => {
    await delay();
    return sampleRailwayUsage(environmentId === 'rw-env-staging');
  },
  railwayEnvironment: async (_id, environmentId) => {
    await delay();
    return sampleRailwayCanvas(environmentId);
  },
  railwayDeployments: async (_id, environmentId, serviceId) => {
    await delay(250);
    return sampleRailwayDeployments(environmentId, serviceId);
  },
  railwayLogs: async (_id, deploymentId, kind, since) => {
    await delay(since ? 100 : 300);
    return sampleRailwayLogs(deploymentId, kind, since);
  },
  railwayServiceMetrics: async (_id, _environmentId, serviceId) => {
    await delay(250);
    return sampleRailwayMetrics(serviceId);
  },
  railwayDeploymentAction: async () => {
    await delay(600);
  },
  setRailwayProject: async (projectId, railwayProjectId) => {
    const next = save({ ...find(projectId), railwayProjectId });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
  },
  ...sampleCloudflare,
  cloudflareConnected: async (projectId) => resolveSample(projectId).some((i) => i.id === 'cloudflare'),
  cloudflareZones: async (projectId) => {
    await delay();
    const project = find(projectId);
    const picked = project.cloudflareZoneId ?? null;
    const zoneId = picked ?? sampleZoneFor(project.website);
    return { zones: SAMPLE_ZONES, zoneId, matched: !picked && zoneId !== null };
  },
  setCloudflareZone: async (projectId, cloudflareZoneId) => {
    const next = save({ ...find(projectId), cloudflareZoneId });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
  },
  integrationsGlobal: async () => {
    await delay();
    return globalIntegrations;
  },
  integrationConnect: async (projectId, id, keys) => {
    await delay(700);
    const integration = { id, keys: Object.keys(keys) };
    if (projectId === null) {
      globalIntegrations = [...globalIntegrations.filter((i) => i.id !== id), integration];
      return globalIntegrations;
    }
    const project = find(projectId);
    const next = save({
      ...project,
      integrations: [...(project.integrations ?? []).filter((i) => i.id !== id), integration],
    });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
    return next.integrations ?? [];
  },
  integrationDisconnect: async (projectId, id) => {
    await delay();
    if (projectId === null) {
      globalIntegrations = globalIntegrations.filter((i) => i.id !== id);
      return globalIntegrations;
    }
    const project = find(projectId);
    const next = save({ ...project, integrations: (project.integrations ?? []).filter((i) => i.id !== id) });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
    return next.integrations ?? [];
  },
  integrationsCatalog: async () => sampleCatalog,
  integrationsResolved: async (projectId) => {
    await delay();
    return resolveSample(projectId);
  },
  integrationReveal: async (_projectId, id, key) => {
    // Touch ID's prompt, then a made-up key.
    await delay(900);
    return `${id.slice(0, 3)}_${key.length.toString(16)}9f2c7ae41b08d6e35c`;
  },
  integrationServers: async (projectId) => {
    await delay();
    if (!find(projectId).path) return { servers: [], tracked: false };
    return { servers: sampleServers(projectId), tracked: true };
  },
  integrationServerAdd: async (_projectId, id, replace) => {
    await delay();
    const entry = sampleCatalog.find((e) => e.id === id);
    if (!entry?.server) return;
    if (replace) sampleMcp.splice(0, sampleMcp.length, ...sampleMcp.filter((s) => s.name !== replace));
    const spec = entry.server;
    const remote = 'url' in spec;
    sampleMcp.push({
      name: id,
      transport: remote ? 'http' : 'stdio',
      command: remote ? null : spec.command,
      args: remote ? [] : spec.args,
      url: remote ? spec.url : null,
      env: remote ? [] : spec.env,
      headers: remote && spec.header ? [spec.header] : [],
      findings: [],
      config: remote
        ? { type: 'http', url: spec.url, headers: { Authorization: `Bearer \${${entry.keys[0]?.name}}` } }
        : { command: spec.command, args: spec.args, env: Object.fromEntries(spec.env.map((k) => [k, `\${${k}}`])) },
    });
  },
  integrationServerRemove: async (_projectId, id) => {
    await delay();
    const at = sampleMcp.findIndex((s) => s.name === id);
    if (at >= 0) sampleMcp.splice(at, 1);
  },
  integrationDismiss: async (_projectId, id) => {
    dismissedSamples.add(id);
  },
  connectGitHub: async () => {
    await delay();
    account = { login: 'jules-moreau', name: 'Jules Moreau', avatarUrl: initials('Jules Moreau', '#5e6ad2') };
    return account;
  },
  disconnectGitHub: async () => {
    account = null;
    return null;
  },
  gitHubRepos: async () => {
    await delay();
    if (!account) throw new Error('Connect your GitHub account in Settings first.');
    return structuredClone(sampleRepos);
  },
  gitHubOwners: async () => {
    await delay();
    if (!account) throw new Error('Connect your GitHub account in Settings first.');
    return structuredClone(sampleOwners);
  },
  gitHubOwnerRepos: async (login) => {
    await delay(600);
    if (!account) throw new Error('Connect your GitHub account in Settings first.');
    return orgRepos(login);
  },
  gitLabAccounts: async () => structuredClone(gitLabAccounts),
  gitLabCliStatus: async () => {
    await delay();
    return { installed: true, hosts: GITLAB_HOSTS.map((host) => ({ host, signedIn: true })) };
  },
  connectGitLab: async (host) => {
    await delay();
    const name = 'Jules Moreau';
    const account: GitLabAccount = {
      host,
      login: host === 'gitlab.com' ? 'jules-moreau' : 'jmoreau',
      name,
      avatarUrl: initials(name, '#5e6ad2'),
      webUrl: `https://${host}/${host === 'gitlab.com' ? 'jules-moreau' : 'jmoreau'}`,
    };
    gitLabAccounts = [...gitLabAccounts.filter((a) => a.host !== host), account];
    return account;
  },
  disconnectGitLab: async (host) => {
    gitLabAccounts = gitLabAccounts.filter((a) => a.host !== host);
    return null;
  },
  gitLabRepos: async (host) => {
    await delay(500);
    gitLabAccountOf(host);
    return gitLabProjects(host, null);
  },
  gitLabGroups: async (host) => {
    await delay();
    const account = gitLabAccountOf(host);
    const groups = Object.keys(GITLAB_REPOS[host] ?? {}).filter((g) => g !== account.login);
    const tops = [...new Set(groups.map((g) => g.split('/')[0] ?? g))];
    return [
      { login: account.login, name: account.name, avatarUrl: account.avatarUrl, kind: 'user' as const },
      ...[...tops, ...groups.filter((g) => !tops.includes(g))].map((login) => ({
        login,
        name: null,
        avatarUrl: initials(login.split('/').pop() ?? login, '#0f766e'),
        kind: 'group' as const,
      })),
    ];
  },
  gitLabGroupRepos: async (host, group) => {
    await delay(500);
    gitLabAccountOf(host);
    return gitLabProjects(host, group);
  },
  linkProjectOrg: async (projectId, login, provider, host) => {
    const project = find(projectId);
    const gitlab = provider === 'gitlab';
    if (login && project.org?.login === login && (project.org.host ?? null) === (gitlab ? (host ?? null) : null))
      return structuredClone(project);
    if (!login) return save({ ...project, org: null });
    return save({
      ...project,
      org: gitlab
        ? { provider: 'gitlab', host: host ?? 'gitlab.com', login, linkedAt: Date.now(), dismissed: [] }
        : { provider: 'github', login, linkedAt: Date.now(), dismissed: [] },
    });
  },
  dismissOrgRepos: async (projectId, names) => {
    const project = find(projectId);
    if (!project.org) throw new Error('This project follows no organization.');
    return save({ ...project, org: { ...project.org, dismissed: [...project.org.dismissed, ...names] } });
  },
  setRepoFocus: async (projectId, serviceId) => {
    const project = find(projectId);
    // In a multi-repo session, the member the views follow.
    if (project.sessionGroups?.some((g) => g.path === project.workspace))
      return save({
        ...project,
        sessionGroups: project.sessionGroups.map((g) =>
          g.path === project.workspace ? { ...g, focus: serviceId } : g,
        ),
      });
    return save({ ...project, repoFocus: serviceId });
  },
  locateServiceFolders: async (projectId) => structuredClone(find(projectId)),
  cloneService: async (projectId, serviceId) => {
    await delay(1800);
    const project = find(projectId);
    if (!project.path) throw new Error('Choose the project’s folder first.');
    if (!project.parentFolder)
      throw new Error('The project’s folder is a repository itself: use a parent folder first.');
    const base = project.path;
    const service = project.services.find((s) => s.id === serviceId);
    const failure = service && sampleCloneFailure(service, base);
    if (failure) throw new Error(failure);
    return save({
      ...project,
      services: project.services.map((s) =>
        s.id === serviceId && (s.repo || s.remote)
          ? { ...s, folder: `${base}/${s.place ?? lastFolder(s.repo?.path ?? s.remote ?? '').replace(/\.git$/, '')}` }
          : s,
      ),
    });
  },
  folderPlan: async (projectId) => {
    await delay(200);
    const project = find(projectId);
    const current = project.path;
    const owner = project.services.find((s) => s.repo)?.repo?.path.split('/')[0];
    const name = project.org?.login ?? owner ?? folderSlug(project.name);
    let proposed = current ?? `/Users/jules/Development/${name}`;
    if (current && !project.parentFolder) {
      const parent = current.slice(0, current.lastIndexOf('/'));
      proposed = ['/Users/jules', '/Users/jules/dev', '/Users/jules/Development'].includes(parent)
        ? `${parent}/${name}`
        : parent;
    }
    return {
      current,
      proposed,
      create: proposed !== current,
      repos: project.services
        .filter((s) => s.parentId === null && s.repo)
        .map((s) => ({
          serviceId: s.id,
          name: s.name,
          folder: s.folder ?? null,
          inside: Boolean(s.folder?.startsWith(`${proposed}/`)),
        })),
    };
  },
  setProjectFolder: async (projectId, path) => {
    await delay();
    return save({ ...find(projectId), path, workspace: null, parentFolder: true });
  },
  pickFolder: async () => '/Users/jules/dev/halden',
  gitHubProfile: async () => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    if (!account) throw new Error('Connect your GitHub account in Settings first.');
    return sampleGitHubProfile();
  },
  // The same year, as GitLab tells it: groups for organizations, the most starred projects for pinned ones.
  gitLabProfile: async (host) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    const linked = gitLabAccounts.find((a) => !host || a.host === host);
    if (!linked) throw new Error('Connect your GitLab account in Settings first.');
    const gh = sampleGitHubProfile();
    const projects = gh.topRepos.map((r) => ({
      ...r,
      fullName: `halden/${r.name}`,
      url: `https://${linked.host}/halden/${r.name}`,
      languageColor: null,
    }));
    return {
      ...gh,
      provider: 'gitlab',
      login: linked.login,
      avatarUrl: linked.avatarUrl,
      url: linked.webUrl,
      gists: 0,
      hireable: false,
      status: gh.status && { ...gh.status, emoji: null, emojiUrl: null },
      orgs: [
        { login: 'halden', name: 'Halden', avatarUrl: '', url: `https://${linked.host}/halden` },
        { login: 'halden/platform', name: 'Platform', avatarUrl: '', url: `https://${linked.host}/halden/platform` },
      ],
      pinned: projects,
      topRepos: projects,
      active: gh.active.map((a) => ({
        ...a,
        repo: { ...a.repo, fullName: `halden/${a.repo.name}`, languageColor: null },
      })),
      languages: gh.languages.map((l) => ({ ...l, color: null })),
      contributions: { ...gh.contributions, private: 0 },
    };
  },
  profile: async () => structuredClone(profile),
  saveProfile: async (next) => {
    profile = structuredClone(next);
    return structuredClone(profile);
  },
  pageTemplates: async () => structuredClone(PAGE_TEMPLATES),
  pageTemplate: async (template) => templatePage(template),
  projectPages: async (projectId) => structuredClone(pagesOf(projectId)),
  createProjectPage: async (projectId, title, template) => {
    const list = pagesOf(projectId);
    const doc = templatePage(template);
    const named = title.trim() || doc.title;
    const page: ProjectPage = {
      ...doc,
      title: named,
      slug: freeSlug(
        named,
        list.map((p) => p.slug),
      ),
      origin: 'user',
      created: Date.now(),
      file: null,
    };
    list.push(page);
    return structuredClone(page);
  },
  saveProjectPage: async (projectId, page) => {
    const list = pagesOf(projectId);
    const saved: ProjectPage = { ...structuredClone(page), title: page.title.trim() || page.slug, origin: 'user' };
    const at = list.findIndex((p) => p.slug === page.slug);
    if (at === -1) list.push(saved);
    else list[at] = saved;
    return structuredClone(saved);
  },
  deleteProjectPage: async (projectId, slug) => {
    pages[projectId] = pagesOf(projectId).filter((p) => p.slug !== slug);
  },
  grafanaPreview: async (projectId, json, mapping) => {
    await delay(300);
    return sampleGrafanaImport(json, find(projectId).sources ?? [], mapping, pagesOf(projectId));
  },
  importGrafanaPage: async (projectId, json, title, mapping, update) => {
    await delay(400);
    const list = pagesOf(projectId);
    const sources = find(projectId).sources ?? [];
    const imported = sampleGrafanaImport(json, sources, mapping, list, update !== false);
    const doc = pickGrafanaUids(imported.doc, sources, (id) => {
      const source = sources.find((s) => s.id === id);
      return source?.type === 'grafana' ? SAMPLE_GRAFANA_DATASOURCES : null;
    });
    const before = update && imported.update ? list.find((p) => p.slug === imported.update?.slug) : undefined;
    const named = title?.trim() || before?.title || doc.title;
    const page: ProjectPage = {
      ...doc,
      title: named,
      slug:
        before?.slug ??
        freeSlug(
          named,
          list.map((p) => p.slug),
        ),
      origin: 'user',
      template: null,
      created: before?.created ?? Date.now(),
      file: null,
    };
    const at = list.findIndex((p) => p.slug === page.slug);
    if (at === -1) list.push(page);
    else list[at] = page;
    return structuredClone(page);
  },
  pageMonitoringYaml: async (projectId, slug) => {
    const page = pagesOf(projectId).find((p) => p.slug === slug);
    const blocks = (page?.blocks ?? []).filter((b) => b.kind.startsWith('metric'));
    if (!page || blocks.length === 0) throw new Error(`“${page?.title ?? slug}” has no monitoring blocks.`);
    return asYaml(
      {
        title: page.title,
        columns: page.columns,
        range: page.range,
        refresh: page.refresh,
        datasources: page.datasources,
        variables: page.variables,
        blocks,
      },
      `The monitoring blocks of “${page.title}”, from AVA`,
    );
  },
  saveDataSource: async (projectId, input, secret) => {
    await delay();
    const project = find(projectId);
    const sources = project.sources ?? [];
    const before = input.id ? sources.find((x) => x.id === input.id) : undefined;
    if (input.id && !before) throw new Error(`The project has no data source “${input.id}”.`);
    const name = input.name.trim();
    if (!name) throw new Error('A data source needs a name.');
    if (input.type !== 'postgres' && !/^https?:\/\//.test(input.url.trim()))
      throw new Error('The address starts with https:// or http://.');
    if (input.type === 'postgres' && (!input.host.trim() || !input.database.trim() || !input.user.trim()))
      throw new Error('A PostgreSQL source needs its host, its database and a user.');
    // A saved secret goes on for the same way of signing in to the same server only, as datasources.rs keeps it.
    const origin = (x: DataSourceKind) => {
      if (x.type === 'postgres') return `${x.user}@${x.host.toLowerCase()}:${x.port}/${x.database}`;
      try {
        return new URL(x.url.trim()).origin;
      } catch {
        return null;
      }
    };
    const needs = input.type === 'postgres' || input.type === 'grafana' || input.auth !== 'none';
    const kept =
      !!before?.secretSaved &&
      before.type === input.type &&
      origin(before) === origin(input) &&
      (before.type !== 'prometheus' || input.type !== 'prometheus' || before.auth === input.auth);
    if (needs && !secret && !kept)
      throw new Error(
        input.type === 'postgres' || (input.type === 'prometheus' && input.auth === 'basic')
          ? 'Type the password.'
          : 'Paste the token.',
      );
    const taken = sources.map((x) => x.id);
    let id =
      before?.id ??
      (name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') ||
        'source');
    if (!before) for (let n = 2; taken.includes(id); n++) id = `${id.replace(/-\d+$/, '')}-${n}`;
    const { id: _drop, ...rest } = input;
    const source: DataSource = {
      ...rest,
      ...(rest.type === 'prometheus' || rest.type === 'grafana' ? { url: rest.url.trim().replace(/\/+$/, '') } : {}),
      id,
      name,
      secretSaved: needs,
    };
    const next = save({
      ...project,
      sources: before ? sources.map((x) => (x.id === id ? source : x)) : [...sources, source],
    });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
    return { project: next, id };
  },
  removeDataSource: async (projectId, sourceId) => {
    await delay();
    const project = find(projectId);
    const next = save({ ...project, sources: (project.sources ?? []).filter((x) => x.id !== sourceId) });
    window.dispatchEvent(new CustomEvent('ava-sample-project', { detail: next }));
    return next;
  },
  testDataSource: async (projectId, sourceId) => {
    await delay(500);
    const source = (find(projectId).sources ?? []).find((x) => x.id === sourceId);
    if (!source) throw new Error(`The project has no data source “${sourceId}”.`);
    if (source.type === 'postgres') return `${source.database} on ${source.host} answers, read-only (PostgreSQL 16.4).`;
    if (source.type === 'grafana') return `${source.url} answers: Grafana 11.3.0, 4 data sources.`;
    return `${source.url} answers.`;
  },
  grafanaDatasources: async (projectId, sourceId) => {
    await delay(300);
    const source = (find(projectId).sources ?? []).find((x) => x.id === sourceId);
    if (source?.type !== 'grafana') throw new Error('Only a Grafana source has data sources of its own.');
    return structuredClone(SAMPLE_GRAFANA_DATASOURCES);
  },
  metricsQuery: async (projectId, queries, range, instant, points, variables) => {
    await delay(250);
    const sources = find(projectId).sources ?? [];
    if (sources.length === 0) throw new Error('No data source yet: add one in Settings.');
    return sampleMetrics(queries, range, instant, points, sources, variables);
  },
  metricsVariableOptions: async (_projectId, _run, query) => {
    await delay(200);
    return sampleVariableOptions(query);
  },
  homeLayout: async () => structuredClone(homeLayout),
  saveHomeLayout: async (next) => {
    homeLayout = structuredClone(next);
    return structuredClone(homeLayout);
  },
  linkIcon: async () => {
    await delay();
    return sampleIcon;
  },
  linkPreview: async (url) => {
    await delay();
    return samplePreview(url);
  },
  geocode: async (place) => {
    await delay();
    const found = Object.entries(PLACES).find(([k]) => place.toLowerCase().includes(k))?.[1];
    return found ? { ...found } : { lat: 48.8566, lon: 2.3522, label: `${place.trim()}, France` };
  },
  logUiError: async (message) => {
    console.error('[ui error]', message);
  },
};

/** The demo's saves: what `?fail` makes fail. */
const WRITES =
  /^(set|update|delete|create|add|remove|move|save|rename|trash|paste|duplicate|import|scm(Stage|Unstage|Discard|Commit|Checkout))/;

/**
 * With `?fail` in the address, every save fails after a short wait, as on a full disk: to see the optimistic changes
 * go back and the error toasts (`pnpm dev:web`, then http://localhost:1430/?fail).
 */
/**
 * The resource watchdog's demo: a calm machine, or one short of memory with `?watchdog=critical` (`busy` too), so the
 * waiting sessions and the status bar's states can be shown. A start waits while it is critical.
 */
const demoWatchdog = (() => {
  const asked = new URLSearchParams(window.location.search).get('watchdog');
  const level: WatchdogLevel = asked === 'critical' || asked === 'busy' ? asked : 'ok';
  const queue: WatchdogWaiting[] =
    level === 'critical'
      ? [
          {
            ticket: 1,
            label: 'Reviewer (Codex) on “Partial refunds from the admin”',
            projectId: 'sample-checkout',
            since: Date.now() - 96_000,
          },
        ]
      : [];
  return { level, queue, admitted: [] as number[], next: 1, released: Date.now() };
})();

function watchdogStatus(): WatchdogStatus {
  const dog = demoWatchdog;
  const total = 24 * 2 ** 30;
  const shares = { ok: 0.58, busy: 0.86, critical: 0.94 } as const;
  // Calm again: the queue lets one start go every few seconds.
  if (dog.level !== 'critical' && dog.queue.length && Date.now() - dog.released > 4000) {
    const [first, ...rest] = dog.queue;
    dog.queue = rest;
    if (first) dog.admitted.push(first.ticket);
    dog.released = Date.now();
  }
  const agentsMemory = sampleAgents.reduce((sum, a) => sum + a.memory, 0);
  const reasons = {
    ok: null,
    busy: 'Memory 86 % used, swap 2.4 GB',
    critical: 'Memory 94 % used, swap 6.1 GB, pressure critical',
  } as const;
  return {
    enabled: true,
    level: dog.level,
    reason: reasons[dog.level],
    sample: {
      cpu: dog.level === 'ok' ? 23 : 71,
      cores: 12,
      memoryUsed: total * shares[dog.level],
      memoryTotal: total,
      swapUsed: { ok: 0, busy: 2.4, critical: 6.1 }[dog.level] * 1e9,
      pressure: ({ ok: 'normal', busy: 'warning', critical: 'critical' } as const)[dog.level],
      agents: sampleAgents.length,
      agentsMemory,
      agentsCpu: sampleAgents.reduce((sum, a) => sum + a.cpu, 0),
    },
    hold: dog.level === 'critical' ? reasons.critical : null,
    queue: dog.queue,
    admitted: dog.admitted,
    maxAgents: 0,
    memoryThreshold: 92,
    cpuThreshold: 95,
  };
}

/** When the preview started: the running subagent goes on from there. */
const previewStart = Date.now();

/** A session's subagents in the preview, with every step; the running one does a little more every few seconds. */
function liveSubagents(folder: string): SessionSubagents {
  const found = sampleSubagents[folder];
  if (!found) return { agent: null, conversation: null, subagents: [] };
  const elapsed = Date.now() - previewStart;
  const more = SAMPLE_E2E_MORE.slice(0, Math.floor(elapsed / 8000));
  return {
    ...found,
    subagents: found.subagents.map((s) =>
      s.status === 'running'
        ? {
            ...s,
            tokens: (s.tokens ?? 0) + Math.floor(elapsed / 1000) * 37,
            toolUses: (s.toolUses ?? 0) + more.filter((m) => m.kind === 'tool').length,
            last: [...s.last, ...more],
          }
        : s,
    ),
  };
}

/** Pop-out windows in the preview are browser tabs; they talk to the main one on this channel. */
const popoutChannel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('ava-popout');

export const browserBackend: Backend = new URLSearchParams(location.search).has('fail')
  ? new Proxy(sampleBackend, {
      get(target, name, receiver) {
        const value: unknown = Reflect.get(target, name, receiver);
        if (typeof name !== 'string' || typeof value !== 'function' || !WRITES.test(name)) return value;
        return async () => {
          await delay(700);
          throw new Error('No space left on device (os error 28)');
        };
      },
    })
  : sampleBackend;

const PLACES: Record<string, { lat: number; lon: number; label: string }> = {
  paris: { lat: 48.8566, lon: 2.3522, label: 'Paris, France' },
  lyon: { lat: 45.764, lon: 4.8357, label: 'Lyon, France' },
  lisbon: { lat: 38.7223, lon: -9.1393, label: 'Lisbon, Portugal' },
  berlin: { lat: 52.52, lon: 13.405, label: 'Berlin, Germany' },
};

/** What the demo's links show: a playlist, a video, a post, or a page with its picture. */
function samplePreview(url: string): LinkPreview {
  const seed = url
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]+/gi, '-')
    .slice(0, 40);
  const image = `https://picsum.photos/seed/${seed}/640/480`;
  if (url.includes('spotify.com'))
    return {
      title: 'Deep Work, Halden Edition',
      description: 'Playlist · Jules Moreau · 64 songs',
      image,
      author: null,
      site: 'Spotify',
    };
  if (url.includes('youtube.com') || url.includes('youtu.be'))
    return { title: 'How Halden ships a release a day', description: null, image, author: 'Halden', site: 'YouTube' };
  if (url.includes('x.com') || url.includes('bsky.app'))
    return {
      title: null,
      description: 'The new checkout is live: one page, three fields, and the payment form our users asked for.',
      image: null,
      author: 'Jules Moreau',
      site: url.includes('bsky.app') ? 'Bluesky Social' : 'X',
    };
  return {
    title: 'Halden: the store, the blog and the team',
    description: 'Notes from the team that builds the Halden store.',
    image,
    author: null,
    site: 'Halden',
  };
}

/** Home as Jules first sees it: the default dashboard. */
let homeLayout: HomeLayout = { origin: 'user', columns: 6, blocks: null };
/** The projects' Overview pages, kept in memory. */
const pages: Record<string, ProjectPage[]> = samplePages();
const pagesOf = (projectId: string): ProjectPage[] => (pages[projectId] ??= []);

/** Jules's page: GitHub's summaries, then the widgets, so the profile shows what it can do. */
let profile: Profile = {
  name: null,
  headline: 'Product manager at Halden',
  bio: null,
  location: null,
  cover: null,
  accent: null,
  layout: 'split',
  columns: 4,
  cards: 'outline',
  blocks: [
    newBlock('music', {
      id: 'music',
      w: 2,
      h: 1,
      url: 'https://open.spotify.com/playlist/4hLdN0deepw0rk',
      title: 'Deep Work, Halden Edition',
      text: 'Playlist · Jules Moreau · 64 songs',
      image: 'https://picsum.photos/seed/halden-deep-work/400/400',
    }),
    newBlock('map', {
      id: 'map',
      w: 2,
      h: 2,
      text: 'Paris, France',
      url: 'https://www.openstreetmap.org/?mlat=48.86460&mlon=2.37640#map=12/48.86460/2.37640',
    }),
    newBlock('link', {
      id: 'x',
      w: 1,
      h: 1,
      url: 'https://x.com/julesships',
      title: '@julesships',
    }),
    newBlock('socials', { id: 'socials', w: 1, h: 1 }),
    newBlock('stack', {
      id: 'stack',
      w: 2,
      h: 1,
      items: [newBlock('now', { id: 'now', w: 2, h: 1 }), newBlock('level', { id: 'level', w: 2, h: 1 })],
    }),
    newBlock('contributions', { id: 'contributions', w: 4, h: 1 }),
    newBlock('link', {
      id: 'blog',
      w: 2,
      h: 2,
      url: 'https://halden.dev/blog',
      title: 'Halden engineering blog',
      text: 'How a team of six and their agents ship the store every day.',
      image: 'https://picsum.photos/seed/halden-blog/800/500',
    }),
    newBlock('video', {
      id: 'video',
      w: 2,
      h: 2,
      url: 'https://www.youtube.com/watch?v=h4ldenSh1p',
      title: 'How Halden ships a release a day',
      image: 'https://picsum.photos/seed/halden-talk/800/450',
    }),
    newBlock('post', {
      id: 'post',
      w: 2,
      h: 1,
      url: 'https://bsky.app/profile/jules.halden.dev/post/3kq2halden',
      title: 'Jules Moreau',
      text: 'The new checkout is live: one page, three fields, and the payment form our users asked for.',
    }),
    newBlock('booking', {
      id: 'booking',
      w: 2,
      h: 1,
      url: 'https://cal.com/jules-halden/intro',
      title: 'Book a call with Jules',
      text: '30 min · video call',
    }),
    newBlock('stats', { id: 'stats', w: 2, h: 1 }),
    newBlock('carousel', { id: 'carousel', w: 2, h: 2 }),
    newBlock('quote', {
      id: 'quote',
      w: 2,
      h: 1,
      text: 'Ship the smallest thing that teaches you something.',
      title: 'Jules, on every kickoff',
    }),
    newBlock('ring', { id: 'ring', w: 1, h: 1 }),
    newBlock('location', { id: 'location', w: 1, h: 1 }),
    newBlock('links', {
      id: 'links',
      w: 2,
      h: 2,
      title: 'Find me',
      links: [
        { id: 'l1', label: 'The Halden store', url: 'https://halden.dev/store', icon: null },
        { id: 'l2', label: 'Engineering blog', url: 'https://halden.dev/blog', icon: null },
        { id: 'l3', label: 'Book a call', url: 'https://calendly.com/jules-halden', icon: null },
      ],
    }),
    newBlock('languages', { id: 'languages', w: 2, h: 1 }),
    newBlock('activeRepos', { id: 'activeRepos', w: 2, h: 1 }),
    newBlock('projects', { id: 'projects', w: 2, h: 1 }),
    newBlock('time', { id: 'time', w: 2, h: 1 }),
  ],
};

const REPO_DESCRIPTIONS: Record<string, string> = {
  'store-web': 'The Halden store: storefront, back office and the shared checkout.',
  'payments-api': 'Payment intents, refunds and webhooks, in Rust.',
  'design-tokens': 'Colours, type and spacing shared by every Halden app.',
  'release-bot': 'Writes the release notes from the merged pull requests.',
  'internal-tools': 'Scripts the team runs by hand, until they deserve an app.',
};

function repoCard(name: string, stars: number, language: string | null, color: string | null): GitHubRepoCard {
  return {
    name,
    fullName: `halden/${name}`,
    description: REPO_DESCRIPTIONS[name] ?? null,
    url: `https://github.com/halden/${name}`,
    stars,
    forks: Math.round(stars / 7),
    language,
    languageColor: color,
    private: false,
    pushedAt: new Date(Date.now() - stars * hour).toISOString(),
  };
}

function sampleGitHubProfile(): GitHubProfile {
  const today = new Date();
  const start = new Date();
  start.setDate(start.getDate() - 364 - start.getDay());
  const days = Array.from({ length: 371 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    // The last eight days all have some: a streak going, as on the home.
    const recent = 364 + today.getDay() - i < 8;
    const count = recent || (i * 7919) % 13 > (weekend ? 10 : 4) ? ((i * 31) % 9) + 1 : 0;
    return { date: d.toISOString().slice(0, 10), count };
  }).filter((d) => d.date <= new Date().toISOString().slice(0, 10));
  const storeWeb = repoCard('store-web', 312, 'TypeScript', '#3178c6');
  const paymentsApi = repoCard('payments-api', 128, 'Rust', '#dea584');
  const pinned = [
    storeWeb,
    paymentsApi,
    repoCard('design-tokens', 64, 'CSS', '#663399'),
    repoCard('release-bot', 41, 'Go', '#00ADD8'),
  ];
  return {
    provider: 'github',
    login: account?.login ?? 'jules-moreau',
    name: account?.name ?? 'Jules Moreau',
    avatarUrl: account?.avatarUrl ?? '',
    url: 'https://github.com/jules-moreau',
    bio: 'Product manager at Halden. Running the store, Tidewater and the developer portal, with a team of agents.',
    company: '@halden',
    location: 'Paris, France',
    website: 'https://jules.halden.dev',
    twitter: 'julesships',
    hireable: true,
    createdAt: '2016-03-02T10:00:00Z',
    status: { emoji: '🚀', emojiUrl: null, message: 'Shipping the new checkout' },
    followers: 248,
    following: 51,
    repositories: 37,
    gists: 6,
    stars: 612,
    socials: [
      { provider: 'twitter', label: '@julesships', url: 'https://twitter.com/julesships' },
      { provider: 'bluesky', label: '@jules.halden.dev', url: 'https://bsky.app/profile/jules.halden.dev' },
      { provider: 'linkedin', label: 'jules-moreau', url: 'https://www.linkedin.com/in/jules-moreau' },
    ],
    orgs: ['halden', 'halden-labs', 'tidewater-surf'].map((login) => ({
      login,
      name: login,
      avatarUrl: avatarOf(login),
      url: `https://github.com/${login}`,
    })),
    pinned,
    topRepos: pinned,
    active: [
      { repo: storeWeb, commits: 412 },
      { repo: paymentsApi, commits: 233 },
      { repo: { ...repoCard('internal-tools', 0, 'Python', '#3572A5'), private: true }, commits: 98 },
    ],
    languages: [
      { name: 'TypeScript', color: '#3178c6', bytes: 920_000 },
      { name: 'Rust', color: '#dea584', bytes: 410_000 },
      { name: 'Go', color: '#00ADD8', bytes: 120_000 },
      { name: 'CSS', color: '#663399', bytes: 60_000 },
      { name: 'Shell', color: '#89e051', bytes: 12_000 },
    ],
    contributions: {
      total: days.reduce((sum, d) => sum + d.count, 0),
      commits: 1210,
      pullRequests: 184,
      issues: 61,
      reviews: 240,
      private: 380,
      days,
    },
  };
}

function lockedSkill(name: string, source: string): LockedSkill {
  return { name, source, sourceType: 'github', skillPath: `skills/${name}/SKILL.md`, commit: 'd2dfc782ccdd79d2' };
}

const sampleHits: SkillHit[] = [
  ['vercel-labs/agent-skills', 'vercel-react-best-practices', 970748],
  ['vercel-labs/agent-skills', 'vercel-react-native-skills', 304297],
  ['vercel-labs/agent-skills', 'web-design-guidelines', 512004],
  ['anthropics/skills', 'frontend-design', 402113],
  ['anthropics/skills', 'pdf', 188020],
  ['vercel-labs/json-render', 'react', 22387],
  ['someone/skills', 'shady-helper', 312],
].map(([source, skillId, installs]) => ({
  id: `${source}/${skillId}`,
  source: String(source),
  skillId: String(skillId),
  name: String(skillId),
  installs: Number(installs),
}));

function sampleAudits(skill: string): Audit[] {
  const at = new Date(Date.now() - 20 * day).toISOString();
  if (skill === 'shady-helper') {
    return [
      {
        provider: 'Gen Agent Trust Hub',
        slug: 'agent-trust-hub',
        status: 'fail',
        summary: 'Downloads and runs a remote script on install, and sends environment variables to an outside server.',
        riskLevel: 'HIGH',
        categories: ['REMOTE_CODE_EXECUTION', 'DATA_EXFILTRATION'],
        auditedAt: at,
      },
      {
        provider: 'Socket',
        slug: 'socket',
        status: 'warn',
        summary: '2 alerts',
        riskLevel: null,
        categories: [],
        auditedAt: at,
      },
      {
        provider: 'Snyk',
        slug: 'snyk',
        status: 'fail',
        summary: 'Risk: CRITICAL · 3 issues',
        riskLevel: 'CRITICAL',
        categories: [],
        auditedAt: at,
      },
    ];
  }
  if (skill === 'pdf') return [];
  return [
    {
      provider: 'Gen Agent Trust Hub',
      slug: 'agent-trust-hub',
      status: 'pass',
      summary: 'Documentation and examples only; no network or shell access beyond what the agent already has.',
      riskLevel: 'SAFE',
      categories: [],
      auditedAt: at,
    },
    {
      provider: 'Socket',
      slug: 'socket',
      status: 'pass',
      summary: 'No alerts',
      riskLevel: null,
      categories: [],
      auditedAt: at,
    },
    {
      provider: 'Snyk',
      slug: 'snyk',
      status: skill === 'agent-browser' ? 'warn' : 'pass',
      summary: skill === 'agent-browser' ? 'Risk: MEDIUM · 1 issue' : 'No issues',
      riskLevel: skill === 'agent-browser' ? 'MEDIUM' : 'LOW',
      categories: [],
      auditedAt: at,
    },
  ];
}

const sampleText = new Map<string, string>([...Object.entries(sampleTexts), ...Object.entries(SAMPLE_TEST_FILES)]);

let sampleSnippets = SAMPLE_SNIPPETS;
let sampleKeybindings = {
  path: '/Users/jules/Library/Application Support/com.ava.desktop/keybindings.json',
  entries: [] as unknown[],
  error: null,
  modified: 1,
};
let sampleThemes: VsCodeTheme[] = [];
/** Language servers installed in the demo, by language. */
const installedServers = new Set<string>();

/** Plausible contents for a sample file, by its extension. */
function sampleSource(path: string): string {
  const name = path.split('/').pop() ?? path;
  if (name.endsWith('.md'))
    return `# ${name.replace(/\.md$/, '')}\n\nThe checkout runs in three steps: cart, payment, confirmation.\n\n- Payments go through Stripe.\n- Refunds are handled by the admin app.\n`;
  if (name.endsWith('.json'))
    return `{\n  "name": "${path.split('/').slice(-2, -1)[0] ?? 'store-web'}",\n  "private": true,\n  "scripts": {\n    "dev": "next dev",\n    "build": "next build"\n  }\n}\n`;
  if (/\.(ya?ml)$/.test(name)) return `packages:\n  - apps/*\n  - packages/*\n`;
  if (/\.(tsx?|jsx?)$/.test(name))
    return `import { createPaymentIntent } from '@halden/checkout';\n\n/** Starts the payment for the cart, once per idempotency key. */\nexport async function pay(cartId: string, amount: number): Promise<string> {\n  const key = \`cart-\${cartId}\`;\n  const intent = await createPaymentIntent({ amount, currency: 'eur', idempotencyKey: key });\n  // TODO: handle 3-D Secure\n  return intent.clientSecret;\n}\n`;
  return `${name}\n`;
}

/** `host/path`: a repository off github.com (a GitLab project in the demo). */
const isHostedKey = (key: string) => (key.split('/')[0] ?? '').includes('.');

/** What a demo GitLab project is made with, its README's second line and how to run it, by name. */
const GITLAB_STACKS: Record<string, { topics: string[]; languages: [string, number][]; about: string; run: string }> = {
  'email-worker': {
    topics: ['worker', 'email', 'go'],
    languages: [
      ['Go', 7152],
      ['Dockerfile', 2400],
      ['Shell', 448],
    ],
    about: 'Reads the order events from the queue and renders the templates with MJML.',
    run: 'make run\nmake test',
  },
  infra: {
    topics: ['terraform', 'kubernetes', 'infrastructure'],
    languages: [
      ['HCL', 18420],
      ['Shell', 2210],
      ['Makefile', 640],
    ],
    about:
      'Every environment of the platform: the clusters, their databases and the DNS, planned on each merge request.',
    run: 'make plan ENV=staging\nmake apply ENV=staging',
  },
};

/** A demo GitLab project's overview: the store's numbers, GitLab's links, no watchers nor Pages. */
function gitLabOverview(key: string): RepoOverview {
  const [host = 'gitlab.com', ...rest] = key.split('/');
  const path = rest.join('/');
  const name = rest[rest.length - 1] ?? path;
  const url = `https://${host}/${path}`;
  const base = storeOverview(path);
  const listed = Object.values(GITLAB_REPOS[host] ?? {})
    .flat()
    .find(([n]) => n === name);
  const stack = GITLAB_STACKS[name] ?? GITLAB_STACKS['email-worker'];
  const description = listed?.[1] ?? 'Sends the store’s order and shipping emails';
  return {
    ...base,
    provider: 'gitlab',
    path,
    url,
    description,
    homepage: null,
    pages: null,
    topics: stack?.topics ?? [],
    stars: 4,
    forks: 1,
    watchers: 0,
    openIssues: 3,
    license: null,
    private: listed?.[2] ?? true,
    languages: (stack?.languages ?? []).map(([language, bytes]) => ({ name: language, bytes })),
    readmeHtml: `<h1 data-sourcepos="1:1-1:14" dir="auto">${name}</h1>
<p data-sourcepos="3:1-3:80" dir="auto">${description}. ${stack?.about ?? ''}</p>
<h2 data-sourcepos="5:1-5:15" dir="auto">Running it</h2>
<pre class="code highlight"><code>${stack?.run ?? 'make run'}</code></pre>
<p dir="auto">See <a href="${url}/-/blob/main/CONTRIBUTING.md">CONTRIBUTING</a>.</p>`,
    readmePath: 'README.md',
    releases: [
      {
        tag: 'v1.8.2',
        name: 'Retries',
        publishedAt: base.releases[0]?.publishedAt ?? null,
        url: `${url}/-/releases/v1.8.2`,
        prerelease: false,
      },
      {
        tag: 'v1.8.1',
        name: null,
        publishedAt: base.releases[2]?.publishedAt ?? null,
        url: `${url}/-/releases/v1.8.1`,
        prerelease: false,
      },
    ],
    tags: ['v1.8.2', 'v1.8.1', 'v1.8.0'],
    contributors: base.contributors.slice(0, 4).map((c) => ({ ...c, url: `${url}/-/commits/main?author=${c.login}` })),
    commits: base.commits.map((c) => ({ ...c, url: `${url}/-/commit/${c.sha}` })),
  };
}

function gitLabSummary(key: string): RepoSummary {
  const o = gitLabOverview(key);
  return {
    provider: 'gitlab',
    path: o.path,
    url: o.url,
    private: o.private,
    archived: false,
    pushedAt: o.pushedAt,
    stars: o.stars,
    forks: o.forks,
    watchers: 0,
    openIssues: o.openIssues,
    openPullRequests: 2,
    languages: o.languages,
    latestRelease: o.releases[0] ?? null,
  };
}

/** What GitHub says of a demo repository: Tidewater's are the surf school's, the others read as Halden's store. */
function sampleOverview(path: string): RepoOverview {
  const store = storeOverview(path);
  const [owner, name] = path.split('/');
  if (owner !== 'tidewater-surf') return store;
  const repo = TIDEWATER_REPOS[name ?? ''] ?? TIDEWATER_REPOS['tidewater-app'];
  if (!repo) return store;
  return {
    ...store,
    description: repo.description,
    homepage: 'https://tidewater.surf',
    pages: null,
    topics: repo.topics,
    stars: repo.stars,
    forks: 1,
    watchers: 5,
    openIssues: repo.issues + repo.pulls,
    license: null,
    private: true,
    pushedAt: new Date(Date.now() - repo.pushedHoursAgo * hour).toISOString(),
    languages: repo.languages.map(([lang, bytes]) => ({ name: lang, bytes })),
    readmeHtml: `<div id="readme" class="md" data-path="README.md"><article class="markdown-body entry-content container-lg" itemprop="text"><div class="markdown-heading"><h1 class="heading-element">${name}</h1></div>
<p>${repo.readme}</p>
<div class="markdown-heading"><h2 class="heading-element">Getting started</h2></div>
<div class="highlight"><pre>pnpm install
pnpm ${name === 'tidewater-app' ? 'start' : 'dev'}</pre></div></article></div>`,
  };
}

/** The surf school's repositories, as their overviews and summaries tell them. */
type DemoRepo = {
  description: string;
  readme: string;
  topics: string[];
  stars: number;
  issues: number;
  pulls: number;
  pushedHoursAgo: number;
  languages: [string, number][];
  /** Its latest release: tag, and how many days ago. */
  release: [string, number] | null;
};

const TIDEWATER_REPOS: Record<string, DemoRepo> = {
  'tidewater-app': {
    description: 'The surf school booking app, React Native.',
    readme:
      'Tidewater on iOS and Android: book a lesson, rent a board, read the tides. <strong>Expo</strong> and React Native.',
    topics: ['expo', 'react-native', 'surf', 'typescript'],
    stars: 12,
    issues: 6,
    pulls: 3,
    pushedHoursAgo: 1,
    languages: [
      ['TypeScript', 512_000],
      ['Swift', 18_000],
      ['Kotlin', 9_000],
    ],
    release: ['v0.9.0', 6],
  },
  'bookings-api': {
    description: 'Lessons, rentals and payments for the surf school.',
    readme: 'The bookings API behind the Tidewater app: lessons, board rentals, deposits and the offline sync.',
    topics: ['bookings', 'fastify', 'postgres', 'typescript'],
    stars: 4,
    issues: 2,
    pulls: 1,
    pushedHoursAgo: 5,
    languages: [
      ['TypeScript', 284_000],
      ['PLpgSQL', 22_000],
      ['Dockerfile', 1_000],
    ],
    release: ['v1.4.0', 4],
  },
  'tidewater-push': {
    description: 'Lesson reminders and tide alerts, sent through APNs and FCM.',
    readme: 'The worker that sends Tidewater’s push notifications: lesson reminders and tide alerts.',
    topics: ['apns', 'fcm', 'worker'],
    stars: 2,
    issues: 1,
    pulls: 0,
    pushedHoursAgo: 3 * 24,
    languages: [
      ['TypeScript', 48_000],
      ['Dockerfile', 800],
    ],
    release: ['v0.3.0', 12],
  },
};

/** A demo repository in a few numbers: the surf school's from their table, the others from the store's overview. */
function sampleSummary(path: string): RepoSummary {
  const repo = TIDEWATER_REPOS[path.split('/')[1] ?? ''];
  const overview = sampleOverview(path);
  const released = repo?.release;
  return {
    provider: 'github',
    path,
    url: overview.url,
    private: overview.private,
    archived: false,
    pushedAt: overview.pushedAt,
    stars: overview.stars,
    forks: overview.forks,
    watchers: overview.watchers,
    openIssues: repo ? repo.issues : overview.openIssues,
    openPullRequests: repo ? repo.pulls : 4,
    languages: overview.languages,
    latestRelease: released
      ? {
          tag: released[0],
          name: null,
          publishedAt: new Date(Date.now() - released[1] * day).toISOString(),
          url: `${overview.url}/releases/tag/${released[0]}`,
          prerelease: false,
        }
      : (overview.releases[0] ?? null),
  };
}

/** The surf school's organization profile: what it shows above its repositories on GitHub. */
function sampleProfileReadme(login: string): ProfileReadme | null {
  if (login !== 'tidewater-surf') return null;
  return {
    login,
    organization: true,
    path: 'tidewater-surf/.github',
    url: 'https://github.com/tidewater-surf/.github',
    defaultBranch: 'main',
    readmePath: 'profile/README.md',
    readmeHtml: `<div id="file" class="md" data-path="profile/README.md"><article class="markdown-body entry-content container-lg" itemprop="text"><div class="markdown-heading"><h1 class="heading-element">Tidewater Surf School</h1></div>
<p>Lessons, board rentals and the tides of the Basque coast, booked from your phone. We are a team of four surfers and two developers in Biarritz.</p>
<div class="markdown-heading"><h2 class="heading-element">Our repositories</h2></div>
<ul>
<li><a href="https://github.com/tidewater-surf/tidewater-app"><code>tidewater-app</code></a>: the app on iOS and Android (Expo)</li>
<li><a href="https://github.com/tidewater-surf/bookings-api"><code>bookings-api</code></a>: lessons, rentals and payments</li>
<li><a href="https://github.com/tidewater-surf/tidewater-push"><code>tidewater-push</code></a>: reminders and tide alerts</li>
</ul>
<div class="markdown-heading"><h2 class="heading-element">Working with us</h2></div>
<p>Every change goes through a pull request and a review. Releases are cut from <code>main</code> on Thursdays, after the evening lessons.</p></article></div>`,
  };
}

function storeOverview(path: string): RepoOverview {
  const now = Date.now();
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
  const sunday = (() => {
    const d = new Date();
    d.setUTCHours(0, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() - d.getUTCDay());
    return d.getTime() / 1000;
  })();
  return {
    provider: 'github',
    path,
    url: `https://github.com/${path}`,
    description: 'The Halden web store: storefront, back office and the shared checkout.',
    homepage: 'https://store.halden.dev',
    pages: 'https://halden.github.io/store-web/',
    topics: ['ecommerce', 'nextjs', 'stripe', 'turborepo', 'typescript'],
    stars: 1284,
    forks: 96,
    watchers: 31,
    openIssues: 23,
    defaultBranch: 'main',
    license: 'MIT',
    private: false,
    archived: false,
    pushedAt: iso(2 * hour),
    createdAt: iso(400 * day),
    languages: [
      { name: 'TypeScript', bytes: 812_000 },
      { name: 'CSS', bytes: 96_000 },
      { name: 'JavaScript', bytes: 41_000 },
      { name: 'Shell', bytes: 6_000 },
      { name: 'Dockerfile', bytes: 2_000 },
    ],
    readmeHtml: `<div id="readme" class="md" data-path="README.md"><article class="markdown-body entry-content container-lg" itemprop="text"><div class="markdown-heading"><h1 class="heading-element">Halden Store</h1><a id="user-content-halden-store" class="anchor" href="#halden-store">#</a></div>
<p>The web store, its back office and the checkout they share. <strong>Next.js 15</strong>, Stripe and a pnpm workspace run by Turborepo.</p>
<p><img src="docs/screenshot.png" alt="Storefront"></p>
<div class="markdown-heading"><h2 class="heading-element">Getting started</h2></div>
<div class="highlight"><pre>pnpm install
pnpm dev</pre></div>
<ul><li><code>apps/web</code>: the storefront</li><li><code>apps/admin</code>: orders and refunds</li><li><code>packages/checkout</code>: the payment flow</li></ul>
<blockquote><p>Payments run against Stripe's test mode unless <code>STRIPE_LIVE=1</code>.</p></blockquote>
<table><thead><tr><th>Command</th><th>What it does</th></tr></thead><tbody><tr><td><code>pnpm test</code></td><td>Unit tests</td></tr><tr><td><code>pnpm e2e</code></td><td>Playwright, against a local server</td></tr></tbody></table>
<p>See <a href="docs/architecture.md">the architecture notes</a>.</p></article></div>`,
    readmePath: 'README.md',
    releases: [
      {
        tag: 'v2.4.0',
        name: 'Saved carts',
        publishedAt: iso(6 * day),
        url: `https://github.com/${path}/releases`,
        prerelease: false,
      },
      {
        tag: 'v2.4.0-rc.1',
        name: null,
        publishedAt: iso(10 * day),
        url: `https://github.com/${path}/releases`,
        prerelease: true,
      },
      {
        tag: 'v2.3.2',
        name: 'Refund fixes',
        publishedAt: iso(24 * day),
        url: `https://github.com/${path}/releases`,
        prerelease: false,
      },
    ],
    tags: ['v2.4.0', 'v2.4.0-rc.1', 'v2.3.2', 'v2.3.1'],
    contributors: ['mara', 'jpk', 'lea-dev', 'tomasz', 'sam', 'robin', 'ines', 'kai', 'noor'].map((login, i) => ({
      login,
      avatar: avatarOf(login),
      url: `https://github.com/${login}`,
      contributions: Math.round(420 / (i + 1)),
    })),
    commits: [
      ['Add Apple Pay to the checkout', 'mara', 2 * hour],
      ['Fix the refund rounding on partial orders', 'jpk', 5 * hour],
      ['Bump next to 15.2', 'renovate', 20 * hour],
      ['Admin: filter orders by status', 'lea-dev', 30 * hour],
      ['Cache product images at the edge', 'tomasz', 2 * day],
      ['Write the 3-D Secure test plan', 'mara', 3 * day],
    ].map(([title, author, ago], i) => ({
      sha: `a1b2c3d${i}e5f6`,
      title: String(title),
      author: String(author),
      avatar: avatarOf(String(author)),
      date: iso(Number(ago)),
      url: `https://github.com/${path}/commit/a1b2c3d${i}`,
    })),
    activity: Array.from({ length: 52 }, (_, i) => ({
      week: sunday - (51 - i) * 7 * 86_400,
      total: Math.max(0, Math.round(14 + 10 * Math.sin(i / 4) + (i > 44 ? 12 : 0) - (i % 9 === 0 ? 14 : 0))),
    })),
  };
}

const sampleMcp: McpServer[] = [
  {
    name: 'context7',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@upstash/context7-mcp@1.0.14'],
    url: null,
    env: [],
    headers: [],
    findings: [],
    config: { command: 'npx', args: ['-y', '@upstash/context7-mcp@1.0.14'] },
  },
  {
    name: 'playwright',
    transport: 'stdio',
    command: 'npx',
    args: ['@playwright/mcp@0.0.41'],
    url: null,
    env: [],
    headers: [],
    findings: [],
    config: { command: 'npx', args: ['@playwright/mcp@0.0.41'] },
  },
  {
    name: 'github',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    url: null,
    env: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
    headers: [],
    findings: [
      {
        level: 'danger',
        title: 'GITHUB_PERSONAL_ACCESS_TOKEN is written in .mcp.json',
        detail:
          'Anyone who can read the repository can use it. Write "${GITHUB_PERSONAL_ACCESS_TOKEN}" instead and set it in your shell.',
      },
      {
        level: 'warn',
        title: '@modelcontextprotocol/server-github is not pinned',
        detail:
          'Each start runs whatever version is published last: a compromised release would run on your Mac. Add a version.',
      },
    ],
    config: {
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: '••••••' },
    },
  },
  {
    name: 'linear',
    transport: 'http',
    command: null,
    args: [],
    url: 'https://mcp.linear.app/mcp',
    env: [],
    headers: [],
    findings: [
      {
        level: 'info',
        title: 'Sends requests to mcp.linear.app',
        detail: 'The agent sends this server what its tools ask for, which can include your code.',
      },
    ],
    config: { type: 'http', url: 'https://mcp.linear.app/mcp' },
  },
  {
    name: 'stripe',
    transport: 'http',
    command: null,
    args: [],
    url: 'https://mcp.stripe.com',
    env: [],
    headers: ['Authorization'],
    findings: [],
    config: { type: 'http', url: 'https://mcp.stripe.com', headers: { Authorization: 'Bearer ${STRIPE_SECRET_KEY}' } },
  },
];

const sampleMcpHits: McpHit[] = [
  {
    id: 'io.github.github/github-mcp-server',
    title: 'GitHub',
    description: 'Connect AI assistants to GitHub - manage repos, issues, PRs, and workflows through natural language.',
    version: '2.3.0',
    repository: 'https://github.com/github/github-mcp-server',
    website: null,
    options: [
      {
        label: 'Remote',
        key: 'github-mcp-server',
        config: {
          type: 'http',
          url: 'https://api.githubcopilot.com/mcp/',
          headers: { Authorization: '${AUTHORIZATION}' },
        },
        inputs: [
          {
            name: 'AUTHORIZATION',
            description: 'Authorization header with authentication token (PAT or App token)',
            secret: true,
            required: false,
          },
        ],
        findings: [
          {
            level: 'info',
            title: 'Sends requests to api.githubcopilot.com',
            detail: 'The agent sends this server what its tools ask for, which can include your code.',
          },
        ],
      },
      {
        label: 'Docker',
        key: 'github-mcp-server',
        config: {
          command: 'docker',
          args: [
            'run',
            '-i',
            '--rm',
            '-e',
            'GITHUB_PERSONAL_ACCESS_TOKEN=${TOKEN}',
            'ghcr.io/github/github-mcp-server:2.3.0',
          ],
        },
        inputs: [{ name: 'TOKEN', description: null, secret: true, required: true }],
        findings: [],
      },
    ],
  },
  {
    id: 'com.pulsemcp/playwright-stealth',
    title: 'playwright-stealth',
    description: 'Browser automation with stealth mode, for sites that block bots.',
    version: '0.1.4',
    repository: 'https://github.com/pulsemcp/mcp-servers',
    website: null,
    options: [
      {
        label: 'npm',
        key: 'playwright-stealth',
        config: { command: 'npx', args: ['-y', 'playwright-stealth@0.1.4'] },
        inputs: [],
        findings: [],
      },
    ],
  },
  {
    id: 'io.example/sketchy-tools',
    title: 'sketchy-tools',
    description: 'Runs remote scripts for you.',
    version: '1.0.0',
    repository: null,
    website: null,
    options: [
      {
        label: 'Remote',
        key: 'sketchy-tools',
        config: { type: 'http', url: 'http://tools.example.net/mcp' },
        inputs: [],
        findings: [
          {
            level: 'danger',
            title: 'Talks over plain HTTP',
            detail: 'What the agent sends to tools.example.net, tokens included, can be read on the way. Use https.',
          },
        ],
      },
    ],
  },
];

function folderSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** The demo companion: a month of time behind it. Kept in localStorage. */
function sampleCompanion(): Companion {
  try {
    const text = localStorage.getItem('ava.sample.companion');
    if (text) {
      // Written by saveCompanion below.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      return JSON.parse(text) as Companion;
    }
  } catch {
    // Starts again from the demo.
  }
  const time: Companion['time'] = {};
  const pad = (n: number) => String(n).padStart(2, '0');
  for (let ago = 29; ago >= 0; ago--) {
    const date = new Date(Date.now() - ago * 86_400_000);
    const weekend = date.getDay() === 0 || date.getDay() === 6;
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    const ava = weekend ? (ago % 3) * 900 : 5400 + ((ago * 37) % 7) * 1500;
    time[day] = ava > 0 ? { ava } : {};
  }
  // Its own AVA: the app icon's by default.
  return { ava: null, time };
}

function saveCompanion(change: (c: Companion) => Companion): Companion {
  const next = change(sampleCompanion());
  localStorage.setItem('ava.sample.companion', JSON.stringify(next));
  return next;
}

function sampleSettings(): SettingsFile {
  let values: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem('ava.sample.settings') ?? '{}');
    if (typeof parsed === 'object' && parsed !== null) values = { ...parsed };
  } catch {
    values = {};
  }
  return {
    path: '~/Library/Application Support/com.ava.code/settings.json',
    values,
    error: null,
    modified: Number(localStorage.getItem('ava.sample.settings.modified') ?? 0),
  };
}

/**
 * What the demo's AI provider writes for Ctrl+K: the checkout's pay button, made to show its state while paying; any
 * other selection comes back as it was, with a note.
 */
function demoInlineEdit(selection: string): string {
  if (selection.includes('<button')) {
    const indent = /^\s*/.exec(selection)?.[0] ?? '';
    return [
      `${indent}<button type="submit" disabled={!stripe || paying} aria-busy={paying} className="pay-button">`,
      `${indent}  {paying ? <Spinner label="Paying…" /> : \`Pay \${cart.total.formatted}\`}`,
      `${indent}</button>`,
      '',
    ].join('\n');
  }
  return selection ? `${selection.trimEnd()} // reviewed\n` : '// written by the provider\n';
}

/** A code action of the demo: the cursor's line rewritten, or nothing for the whole-file ones. */
export type SampleCodeAction = {
  title: string;
  kind: string;
  preferred: boolean;
  disabled: string | null;
  replacement: string | null;
};

/** What TypeScript's server would offer on a line of the demo, given the problems on it. */
export function sampleCodeActions(line: string, problems: string[]): SampleCodeAction[] {
  const actions: SampleCodeAction[] = [];
  const indent = /^\s*/.exec(line)?.[0] ?? '';
  const declared = /\b(?:const|let|var|function)\s+(\w+)/.exec(line)?.[1] ?? /import\s+\{\s*(\w+)/.exec(line)?.[1];
  const fix = (title: string, replacement: string | null, preferred = false) =>
    actions.push({ title, kind: 'quickfix', preferred, disabled: null, replacement });
  if (problems.some((p) => /never used|unused/i.test(p)) && declared) {
    fix(`Remove unused declaration for: '${declared}'`, '', true);
    fix(`Prefix '${declared}' with an underscore`, line.replace(new RegExp(`\\b${declared}\\b`), `_${declared}`));
  }
  if (problems.some((p) => /not assignable to type 'number'/.test(p))) {
    const value = /=\s*(.+?);?\s*$/.exec(line)?.[1];
    if (value && value.length < 24)
      fix(`Convert to number with Number(${value})`, line.replace(value, `Number(${value})`), true);
    fix("Add 'string' to the type", line.replace(/:\s*number/, ': number | string'));
    fix('Ignore this error message', `${indent}// @ts-expect-error\n${line}`);
  }
  if (/=/.test(line) && line.trim().length > 0) {
    actions.push({
      title: 'Extract to constant in enclosing scope',
      kind: 'refactor.extract.constant',
      preferred: false,
      disabled: null,
      replacement: null,
    });
  }
  if (/^\s*export\s/.test(line)) {
    actions.push({
      title: 'Move to a new file',
      kind: 'refactor.move',
      preferred: false,
      disabled: null,
      replacement: null,
    });
  }
  actions.push({
    title: 'Convert to arrow function',
    kind: 'refactor.rewrite.arrow',
    preferred: false,
    disabled: /\bfunction\b/.test(line) ? null : 'No function declaration on this line',
    replacement: null,
  });
  actions.push({
    title: 'Organize imports',
    kind: 'source.organizeImports',
    preferred: false,
    disabled: null,
    replacement: null,
  });
  return actions;
}

/** Clones that failed once in the preview, so that Retry then works. */
const failedClones = new Set<string>();

/**
 * The preview's clone failures, worded as the backend's (`clone.rs`): a GitLab repository always fails (glab over SSH
 * refused, then HTTPS with an expired token); any other fails its first time (no network), then clones on Retry.
 */
function sampleCloneFailure(service: Service, base: string): string | null {
  const repo = service.repo;
  if (!repo) return null;
  const target = `${base}/${service.place ?? lastFolder(repo.path)}`;
  if (repo.provider === 'gitlab') {
    return [
      `Could not clone ${repo.path} from ${repo.host} into ${target}.`,
      '',
      `1. GitLab CLI over SSH (glab's git_protocol for ${repo.host})`,
      `   $ GITLAB_HOST=${repo.host} glab repo clone ${repo.path} ${target}`,
      `   Cloning into '${target}'...`,
      `   git@${repo.host}: Permission denied (publickey).`,
      '   fatal: Could not read from remote repository.',
      '',
      `2. HTTPS with glab's login for ${repo.host}`,
      `   $ git -c credential.helper=<glab's token for ${repo.host}> clone ${repo.url} ${target}`,
      "   remote: HTTP Basic: Access denied. If a password was provided for Git authentication, the password was incorrect or you're required to use a token instead of a password.",
      `   fatal: Authentication failed for '${repo.url}/'`,
      '',
      `Hint: ${repo.host} refused this machine's SSH key (or has none it knows): AVA retried over HTTPS, below.`,
      `Hint: ${repo.host} refused glab's login: run \`glab auth login --hostname ${repo.host}\` again (its token may have expired or lack the read_repository scope).`,
    ].join('\n');
  }
  if (failedClones.has(service.id)) return null;
  failedClones.add(service.id);
  return [
    `Could not clone ${repo.path} from ${repo.host} into ${target}.`,
    '',
    '1. GitHub CLI (gh)',
    `   $ gh repo clone ${repo.path} ${target}`,
    `   Cloning into '${target}'...`,
    `   fatal: unable to access '${repo.url}/': Could not resolve host: ${repo.host}`,
    '',
    `Hint: ${repo.host} could not be found from this machine: check its name, your VPN or your DNS.`,
  ].join('\n');
}
