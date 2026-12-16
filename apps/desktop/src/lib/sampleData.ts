import triageTemplate from '../../src-tauri/resources/automation-templates/issue-triage.md?raw';
/*
 * The demo projects of `pnpm dev:web`: Halden, a made-up company, and four projects a project manager would run there.
 * They are what the README and the website show (`pnpm capture`), so keep them believable and consistent.
 */
import type {
  Ask,
  AutomationRecord,
  Banner,
  CiCheck,
  InboxItem,
  Project,
  PullCi,
  PullCommit,
  PullDiscussion,
  PullFile,
  PullView,
  RailwayUsage,
  Repo,
  Run,
  RunEntry,
  Service,
  Session,
  Sprint,
  SprintStats,
  Task,
  TaskPriority,
  TaskStatus,
  ProjectPage,
  DataSource,
} from './api';
import { askSummary } from './asks';
import { parseTemplate } from './automations';
import type { Canvas, Frame } from './design/types';
import { templatePage } from './pageTemplates';
import { newBlock } from './profile';

const hour = 3_600_000;
const day = 24 * hour;

export const HOME = '/Users/jules';
export const SESSIONS = `${HOME}/ava/sessions`;
/** Tidewater's multi-repo session. */
const TIDEWATER_GROUP = 'tidewater-offline-bookings';

/** A logo as the website's favicon would give it: a rounded square, a colour and a mark. */
function logo(color: string, mark: string): string {
  return `data:image/svg+xml;base64,${btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/>${mark}</svg>`,
  )}`;
}

const stroke = 'fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"';
export const ICONS = {
  store: logo(
    '#0f766e',
    `<path d="M9.5 13h13l-1 10h-11z" ${stroke}/><path d="M13 13v-1.5a3 3 0 0 1 6 0V13" ${stroke}/>`,
  ),
  tidewater: logo(
    '#2563eb',
    `<path d="M7 19c3-3 6 3 9 0s6 3 9 0" ${stroke}/><path d="M7 13.5c3-3 6 3 9 0s6 3 9 0" ${stroke}/>`,
  ),
  atlas: logo(
    '#b45309',
    `<circle cx="16" cy="16" r="7.5" ${stroke}/><path d="M8.5 16h15M16 8.5c-3 4-3 11 0 15M16 8.5c3 4 3 11 0 15" ${stroke}/>`,
  ),
  relay: logo('#7c3aed', `<path d="M10 22V10h7a4 4 0 0 1 0 8h-7M16 18l6 4" ${stroke}/>`),
  // AVA Code's own project: its website's icon, AVA.
  ava: '/icon.png',
};

function repo(url: string): Repo | null {
  const match = /^https:\/\/([^/]+)\/(.+)$/.exec(url);
  if (!match?.[1] || !match[2]) return null;
  return { provider: match[1] === 'github.com' ? 'github' : 'gitlab', url, host: match[1], path: match[2] };
}

function service(id: string, name: string, url: string, folder: string | null = null): Service {
  return {
    id,
    name,
    repo: repo(url),
    createdAt: Date.now() - 60 * day,
    parentId: null,
    path: null,
    manifest: null,
    workspace: null,
    inspectedAt: null,
    icon: null,
    folder,
  };
}

/**
 * The folder "Open an existing folder…" picks in `pnpm dev:web`: Halden's repositories cloned in groups, as a company
 * keeps them, two on its own GitLab (one not cloned yet, to clone back at its place) and one without a remote. Opening it
 * makes a project of all of them.
 */
export function sampleFolderOfRepos(): { path: string; services: Service[] } {
  const base = `${HOME}/dev/halden`;
  const clone = (place: string, name: string, remote: string | null, missing = false): Service => {
    const hosted = remote ? /^git@([^:]+):(.+)\.git$/.exec(remote) : null;
    const url = hosted?.[1] && hosted[2] ? `https://${hosted[1]}/${hosted[2]}` : null;
    return {
      ...service(`folder-${place.replaceAll('/', '-')}`, name, url ?? '', missing ? null : `${base}/${place}`),
      createdAt: Date.now(),
      place,
      remote,
    };
  };
  return {
    path: base,
    services: [
      clone('products/store/web', 'store-web', 'git@github.com:halden/store-web.git'),
      clone('products/store/payments-api', 'payments-api', 'git@github.com:halden/payments-api.git'),
      clone('products/tidewater/app', 'tidewater-app', 'git@github.com:tidewater-surf/tidewater-app.git'),
      clone('products/tidewater/bookings-api', 'bookings-api', 'git@github.com:tidewater-surf/bookings-api.git'),
      clone('libs/ui', 'ui', 'git@github.com:halden/ui.git'),
      clone('libs/auth-sdk', 'auth-sdk', 'git@github.com:halden/auth-sdk.git'),
      clone('platform/infra/terraform', 'terraform', 'git@git.halden.dev:platform/terraform.git'),
      clone('platform/infra/k8s/charts', 'charts', 'git@git.halden.dev:platform/charts.git', true),
      clone('docs/handbook', 'handbook', null),
    ],
  };
}

type Extra = Partial<
  Pick<
    Task,
    | 'priority'
    | 'version'
    | 'due'
    | 'pullRequest'
    | 'pullRequests'
    | 'issue'
    | 'description'
    | 'parentId'
    | 'blockedBy'
    | 'size'
    | 'type'
    | 'assignees'
    | 'tags'
    | 'activity'
    | 'properties'
  >
> & {
  services?: string[];
};

/** A small stable number from a string, to spread the sample dates. */
const spread = (text: string, mod: number) => [...text].reduce((sum, c) => sum * 31 + c.charCodeAt(0), 7) % mod;

function task(id: string, title: string, status: TaskStatus, extra: Extra = {}): Task {
  const { services = [], ...fields } = extra;
  // Done tasks say when they got there, for the Home overview's "Tasks shipped" and the XP.
  const doneAt = Date.now() - spread(id, 12) * day - spread(title, 8) * hour;
  return {
    activity:
      status === 'done' ? [{ at: doneAt, actor: 'you', action: 'status', from: 'inReview', to: 'done' }] : undefined,
    id,
    title,
    description: '',
    status,
    serviceId: services[0] ?? null,
    serviceIds: services,
    parentId: null,
    createdAt: Date.now() - day,
    priority: null,
    version: null,
    due: null,
    pullRequest: null,
    issue: null,
    ...fields,
  };
}

const p = (priority: TaskPriority) => ({ priority });
const inDays = (n: number) => new Date(Date.now() + n * day).toISOString().slice(0, 10);

const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Time spent in AVA on a project over the last ten months: weekdays mostly, a quiet stretch in the summer, more
 * lately. Project 1 also has weekend sessions lately, so the demo shows a streak going.
 */
function timeLog(seed: number): Record<string, number> {
  return Object.fromEntries(
    Array.from({ length: 300 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const weekend = d.getDay() === 0 || d.getDay() === 6;
      const noise = (i * 2731 * seed + seed * 977) % 9000;
      const recent = i < 60 ? 1.3 : 1;
      let seconds = weekend ? 0 : (900 + noise * 0.6) * recent;
      if (seed === 1) seconds *= 1.6;
      if (seed === 1 && i < 16) seconds = Math.max(seconds, 2400 + noise / 3);
      if (d.getMonth() === 7 && seed !== 1) seconds = 0; // August off
      if (noise % 7 === seed) seconds = 0; // a day elsewhere
      if (seed > 2 && i % seed !== 0 && i > 20) seconds /= 3;
      return [dayKey(d), Math.round(seconds)];
    }).filter(([, seconds]) => Number(seconds) > 0),
  );
}

/** A day's time spread over the hours it happened: mornings and afternoons, a late evening now and then. */
function hoursOf(seconds: number, seed: number): Record<string, number> {
  const weights: Record<string, number> = { 9: 2, 10: 4, 11: 4, 12: 1, 14: 3, 15: 4, 16: 4, 17: 2, 18: 1 };
  if (seed % 3 === 0) Object.assign(weights, { 21: 2, 22: 2, 23: 1 });
  if (seed % 5 === 0) Object.assign(weights, { 7: 1, 8: 2 });
  const sum = Object.values(weights).reduce((a, b) => a + b, 0);
  return Object.fromEntries(Object.entries(weights).map(([h, w]) => [h, Math.round((seconds * w) / sum)]));
}

/** The hours of a project's time log, for the last month. */
function hoursLog(seed: number): Project['timeDetail'] {
  return Object.fromEntries(
    Object.entries(timeLog(seed))
      .slice(0, 30)
      .map(([key, seconds], i) => [key, { languages: {}, files: {}, branches: {}, hours: hoursOf(seconds, seed + i) }]),
  );
}

/** Where the time went on the days the Code tab was used: by language, file and branch. */
function timeDetailLog(): Project['timeDetail'] {
  const hours = hoursLog(1) ?? {};
  return Object.fromEntries(
    Array.from({ length: 24 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const s = 600 + ((i * 377) % 900);
      const extra: Record<string, number> = i % 4 === 0 ? { Rust: s / 2, YAML: s / 5 } : {};
      return [
        dayKey(d),
        {
          hours: hours[dayKey(d)]?.hours ?? {},
          languages: { TypeScript: 4 * s, CSS: s, JSON: s / 3, Markdown: s / 2, ...extra },
          files: {
            'apps/web/src/checkout/CheckoutForm.tsx': 2 * s,
            'apps/web/src/checkout/useCart.ts': s,
            'apps/web/src/checkout/PaymentStep.tsx': s,
            'apps/web/src/styles/checkout.css': s,
            'package.json': s / 3,
            'README.md': s / 2,
            'apps/web/src/lib/money.ts': s / 4,
          },
          branches: { 'stripe-elements': 4 * s, main: s },
        },
      ];
    }),
  );
}

const pattern = (name: string, color: string): Banner => ({ kind: 'pattern', pattern: name, color });

const storeDescription = `The new checkout of the Halden store: one page instead of four, Stripe Elements, Apple Pay and saved cards. Ships **before the spring sale** (March 2).

## Milestones

- [x] Mockups signed off with design
- [x] Payments API on Stripe's Payment Intents
- [ ] Apple Pay and Google Pay
- [ ] Load test at 5× the Black Friday peak (\`k6\`)

## People

Product: Jules · Design: Inès · Web: Mara, Kai · Payments: Tomasz`;

const stripeTask = `The card field is a plain input that posts to our API. Replace it with Stripe's **Payment Element**, so 3-D Secure, Apple Pay and Google Pay come with it.

## Done when

- [x] The Payment Element replaces \`CardInput\`
- [ ] 3-D Secure challenges pass with Stripe's test cards
- [ ] The coupon field still applies before the payment
- [ ] Errors from the bank show under the form, in the shopper's language

> Keep the form on our page: no redirect to Stripe Checkout (decided on Dec 2, see the memory).`;

/**
 * Halden Store's Overview pages: a Weekly from its template, and the 2.5 launch page its Claude laid out through
 * `ava-pages` (an agent's page says so in its header).
 */
export function samplePages(): Record<string, ProjectPage[]> {
  const open = ['todo', 'inProgress', 'inTesting', 'inReview', 'waitingForMerge'] as const;
  const release = { versions: ['2.5.0'] };
  return {
    'sample-checkout': [
      { slug: 'weekly', origin: 'user', created: Date.now() - 20 * day, file: null, ...templatePage('weekly') },
      {
        slug: 'launch-2-5',
        title: 'Launch 2.5',
        origin: 'agent',
        template: null,
        columns: 6,
        created: Date.now() - 2 * day,
        file: null,
        blocks: [
          newBlock('taskCount', {
            id: 'open',
            w: 1,
            h: 1,
            title: 'Open for 2.5',
            filter: { ...release, statuses: [...open] },
          }),
          newBlock('taskCount', {
            id: 'points',
            w: 1,
            h: 1,
            title: 'Points left',
            filter: { ...release, statuses: [...open] },
            measure: 'points',
          }),
          newBlock('taskCount', {
            id: 'bugs',
            w: 1,
            h: 1,
            title: 'Open bugs',
            filter: { statuses: [...open], types: ['bug'] },
          }),
          newBlock('taskCount', { id: 'late', w: 1, h: 1, title: 'Overdue', filter: { dues: ['overdue'] } }),
          newBlock('note', {
            id: 'gonogo',
            w: 2,
            h: 1,
            title: 'Go / no-go, Thursday',
            text: '- [x] Refunds behind a flag\n- [ ] Receipts in the shopper’s language\n- [ ] Load test on payments',
          }),
          newBlock('taskList', {
            id: 'left',
            w: 3,
            h: 2,
            title: 'What is left for 2.5',
            filter: { ...release, statuses: [...open] },
          }),
          newBlock('taskChart', {
            id: 'by-status',
            w: 3,
            h: 2,
            title: '2.5 by status',
            filter: release,
            field: 'status',
            chart: 'donut',
          }),
          newBlock('services', { id: 'services', w: 6, h: 2 }),
        ],
      },
      {
        slug: 'production',
        title: 'Production',
        origin: 'user',
        template: null,
        columns: 6,
        created: Date.now() - day,
        file: null,
        blocks: sampleMonitoringBlocks(),
      },
      { slug: 'orders', created: Date.now() - 6 * 3_600_000, ...sampleOrdersPage() },
    ],
  };
}

/** Halden Store's data sources in the demo: its Prometheus (a token saved) and its orders database's read replica. */
export const SAMPLE_SOURCES: DataSource[] = [
  {
    id: 'prometheus',
    name: 'Prometheus',
    type: 'prometheus',
    url: 'https://prometheus.halden.example',
    auth: 'bearer',
    secretSaved: true,
  },
  {
    id: 'orders-db',
    name: 'Orders DB',
    type: 'postgres',
    host: 'orders-ro.db.halden.example',
    port: 5432,
    database: 'orders',
    user: 'grafana_ro',
    sslmode: 'require',
    secretSaved: true,
  },
];

/** The Orders page's data source, as Halden's Grafana named its PostgreSQL. */
const ORDERS_DS = 'P3A1F0C9D2E5B7A41';

/**
 * The Orders page, imported from Halden's Grafana: the orders database read directly (`Orders DB`), its variables
 * at the top (regions, channels, what "stuck" means), its SQL with Grafana's macros.
 */
function sampleOrdersPage(): Omit<ProjectPage, 'slug' | 'created'> {
  const where = `$__timeFilter(created_at)\n  AND region IN (\${region:sqlstring})\n  AND channel IN (\${channel:sqlstring})`;
  return {
    title: 'Orders',
    origin: 'user',
    template: null,
    columns: 6,
    file: null,
    range: '24h',
    refresh: '1m',
    grafana: { uid: 'halden-orders', version: 12 },
    datasources: [{ uid: ORDERS_DS, type: 'grafana-postgresql-datasource', name: 'orders-db', source: 'orders-db' }],
    variables: [
      {
        name: 'region',
        type: 'custom',
        label: 'Region',
        query: 'eu-west, eu-central, us-east',
        multi: true,
        includeAll: true,
        current: ['$__all'],
        options: [],
        hide: false,
      },
      {
        name: 'channel',
        type: 'query',
        label: 'Channel',
        query: 'SELECT DISTINCT channel FROM orders ORDER BY 1',
        datasource: ORDERS_DS,
        multi: true,
        includeAll: true,
        current: ['web', 'ios', 'android'],
        options: [],
        hide: false,
      },
      {
        name: 'stuck_minutes',
        type: 'textbox',
        label: 'Stuck after (min)',
        query: '30',
        multi: false,
        includeAll: false,
        current: [],
        options: [],
        hide: false,
      },
    ],
    blocks: [
      newBlock('metricStat', {
        id: 'orders',
        w: 1,
        h: 1,
        title: 'Orders',
        datasource: ORDERS_DS,
        queries: [{ expr: `SELECT count(*) AS orders\nFROM orders\nWHERE ${where}`, format: 'table', key: 'rawSql' }],
      }),
      newBlock('metricStat', {
        id: 'revenue',
        w: 1,
        h: 1,
        title: 'Revenue',
        datasource: ORDERS_DS,
        queries: [
          {
            expr: `SELECT sum(amount_eur) AS revenue\nFROM orders\nWHERE status = 'paid' AND ${where}`,
            format: 'table',
            key: 'rawSql',
          },
        ],
        unit: 'currencyEUR',
      }),
      newBlock('metricStat', {
        id: 'success',
        w: 1,
        h: 1,
        title: 'Payment success',
        datasource: ORDERS_DS,
        queries: [
          {
            expr: `SELECT avg((status = 'paid')::int) AS success\nFROM orders\nWHERE status <> 'pending' AND ${where}`,
            format: 'table',
            key: 'rawSql',
          },
        ],
        unit: 'percentunit',
        decimals: 1,
        thresholds: [{ color: 'red' }, { value: 0.95, color: 'orange' }, { value: 0.97, color: 'green' }],
      }),
      newBlock('metricStat', {
        id: 'stuck',
        w: 1,
        h: 1,
        title: 'Stuck over $stuck_minutes min',
        datasource: ORDERS_DS,
        queries: [
          {
            expr: "SELECT count(*) AS stuck\nFROM orders\nWHERE status = 'pending'\n  AND created_at < now() - interval '${stuck_minutes} minutes'",
            format: 'table',
            key: 'rawSql',
          },
        ],
        thresholds: [{ color: 'green' }, { value: 1, color: 'orange' }, { value: 5, color: 'red' }],
      }),
      newBlock('metricStat', {
        id: 'payout',
        w: 2,
        h: 1,
        title: 'Last payout from Stripe',
        datasource: ORDERS_DS,
        queries: [{ expr: 'SELECT max(paid_out_at) AS last_payout_at FROM payouts', format: 'table', key: 'rawSql' }],
        fields: [{ name: 'last_payout_at', unit: 'dateTimeFromNow' }],
      }),
      newBlock('metricSeries', {
        id: 'per-5m',
        w: 3,
        h: 2,
        title: 'Orders per 5 minutes',
        datasource: ORDERS_DS,
        queries: [
          {
            expr: `SELECT $__timeGroupAlias(created_at, '5m', 0), count(*) AS paid\nFROM orders\nWHERE status = 'paid' AND ${where}\nGROUP BY 1 ORDER BY 1`,
            format: 'time_series',
            refId: 'A',
            key: 'rawSql',
          },
          {
            expr: `SELECT $__timeGroupAlias(created_at, '5m', 0), count(*) AS failed\nFROM orders\nWHERE status = 'failed' AND ${where}\nGROUP BY 1 ORDER BY 1`,
            format: 'time_series',
            refId: 'B',
            key: 'rawSql',
          },
        ],
        fields: [
          { name: 'paid', rename: 'Paid', color: 'green' },
          { name: 'failed', rename: 'Failed', color: 'red' },
        ],
      }),
      newBlock('metricSeries', {
        id: 'by-channel',
        w: 3,
        h: 2,
        title: 'Orders by channel',
        datasource: ORDERS_DS,
        queries: [
          {
            expr: `SELECT $__timeGroupAlias(created_at, $__interval), channel AS metric, count(*) AS value\nFROM orders\nWHERE ${where}\nGROUP BY 1, 2 ORDER BY 1`,
            format: 'time_series',
            key: 'rawSql',
          },
        ],
      }),
      newBlock('metricTable', {
        id: 'declined',
        w: 6,
        h: 2,
        title: 'Latest declined payments',
        datasource: ORDERS_DS,
        queries: [
          {
            expr: `SELECT created_at AS "time", order_id, channel, region, amount_eur, decline_code\nFROM orders\nWHERE status = 'failed' AND ${where}\nORDER BY created_at DESC\nLIMIT 10`,
            format: 'table',
            key: 'rawSql',
          },
        ],
        fields: [
          { name: 'time', rename: 'When' },
          { name: 'order_id', rename: 'Order' },
          { name: 'channel', rename: 'Channel' },
          { name: 'region', rename: 'Region' },
          { name: 'amount_eur', rename: 'Amount', unit: 'currencyEUR' },
          { name: 'decline_code', rename: 'Reason' },
        ],
      }),
    ],
  };
}

/**
 * The Production page's monitoring blocks, as importing Halden's Grafana dashboard made them: the checkout's traffic,
 * errors, latency and pods, read from its Prometheus (the demo backend draws believable series for them).
 */
function sampleMonitoringBlocks() {
  const ns = 'namespace=~"(checkout|payments)"';
  const rate = (filter: string) => `sum(rate(http_requests_total{${filter}}[$__rate_interval]))`;
  const quantile = (q: number) =>
    `histogram_quantile(${q}, sum by (le) (rate(http_request_duration_seconds_bucket{${ns}}[$__rate_interval])))`;
  return [
    newBlock('metricStat', {
      id: 'rps',
      w: 1,
      h: 1,
      title: 'Requests / s',
      queries: [{ expr: rate(ns) }],
      unit: 'reqps',
      refresh: '30s',
    }),
    newBlock('metricStat', {
      id: 'errors',
      w: 1,
      h: 1,
      title: 'Error rate',
      queries: [{ expr: `${rate(`${ns}, status=~"5.."`)}\n/\n${rate(ns)}` }],
      unit: 'percentunit',
      decimals: 2,
      reduce: 'mean',
      thresholds: [{ color: 'green' }, { value: 0.01, color: 'orange' }, { value: 0.05, color: 'red' }],
      refresh: '30s',
    }),
    newBlock('metricStat', {
      id: 'p99',
      w: 1,
      h: 1,
      title: 'p99 latency',
      queries: [{ expr: quantile(0.99) }],
      unit: 's',
      thresholds: [{ color: 'green' }, { value: 0.5, color: 'orange' }, { value: 1, color: 'red' }],
      refresh: '30s',
    }),
    newBlock('metricGauge', {
      id: 'cpu',
      w: 1,
      h: 1,
      title: 'CPU of requests',
      queries: [
        {
          expr: `100 * sum(rate(container_cpu_usage_seconds_total{${ns}}[$__rate_interval])) / sum(kube_pod_container_resource_requests{${ns}, resource="cpu"})`,
        },
      ],
      unit: 'percent',
      min: 0,
      max: 100,
      thresholds: [{ color: 'green' }, { value: 70, color: 'yellow' }, { value: 90, color: 'red' }],
      refresh: '30s',
    }),
    newBlock('note', {
      id: 'runbook',
      w: 2,
      h: 1,
      title: 'Runbook',
      text: '**Error rate above 1 %:** check the last deploy, then Stripe’s status page. Roll back with `kubectl rollout undo deploy/checkout`.',
    }),
    newBlock('metricSeries', {
      id: 'by-status',
      w: 3,
      h: 2,
      title: 'Requests by status',
      queries: [{ expr: `sum by (status) (rate(http_requests_total{${ns}}[$__rate_interval]))`, legend: '{{status}}' }],
      unit: 'reqps',
      refresh: '30s',
    }),
    newBlock('metricSeries', {
      id: 'latency',
      w: 3,
      h: 2,
      title: 'Latency p50 / p99',
      queries: [
        { expr: quantile(0.5), legend: 'p50' },
        { expr: quantile(0.99), legend: 'p99' },
      ],
      unit: 's',
      thresholds: [{ color: 'green' }, { value: 0.5, color: 'orange' }],
      refresh: '30s',
    }),
    newBlock('metricTable', {
      id: 'pods',
      w: 6,
      h: 2,
      title: 'Pod restarts, last hour',
      queries: [
        {
          expr: `sum by (pod) (increase(kube_pod_container_status_restarts_total{${ns}}[1h]))`,
          legend: '{{pod}}',
        },
      ],
      thresholds: [{ color: 'green' }, { value: 3, color: 'red' }],
    }),
  ];
}

export function sampleProjects(): Project[] {
  const keys: Record<string, string> = {
    'sample-checkout': 'STO',
    'sample-tidewater': 'TID',
    'sample-atlas': 'ATL',
    'sample-relay': 'REL',
  };
  // Keys and numbers as the app gives them: tasks numbered in board order.
  return rawProjects().map((project) => {
    const numbered = {
      ...project,
      key: keys[project.id],
      tasks: project.tasks.map((t, i) => ({ ...t, number: i + 1 })),
      sources: project.id === 'sample-checkout' ? structuredClone(SAMPLE_SOURCES) : [],
    };
    return project.id === 'sample-checkout' ? withSprints(numbered) : numbered;
  });
}

/** A closed sprint's numbers as AVA kept them: a burndown that ends at what was left undone. */
function closedResult(committed: number, completed: number, start: number, days: number): SprintStats {
  // Work lands in steps, slow at first: each day's remaining never above the day before's.
  let left = committed;
  const burndown = Array.from({ length: days }, (_, i) => {
    const ease = i === days - 1 ? 1 : Math.max(0, (i / (days - 1)) ** 1.3 + (spread(`d${start}${i}`, 7) - 3) / 50);
    left = Math.min(left, Math.max(committed - completed, Math.round(committed - completed * Math.min(1, ease))));
    return { day: inDays(start + i), remaining: left, ideal: (committed * (days - 1 - i)) / (days - 1) };
  });
  return {
    committed,
    scope: committed,
    completed,
    tasks: Math.round(committed / 2.4),
    doneTasks: Math.round(completed / 2.4),
    unsizedTasks: 0,
    capacity: committed + 4,
    members: [],
    unassigned: 0,
    burndown,
    taskIds: [],
  };
}

/**
 * Halden Store runs two-week sprints: three closed ones for the velocity, Sprint 9 under way since six days ago, and
 * Sprint 10 being planned. The current sprint's done tasks say when they got there, for its burndown.
 */
function withSprints(project: Project): Project {
  const closed = (id: string, n: number, start: number, committed: number, completed: number): Sprint => ({
    id,
    name: `Sprint ${n}`,
    start: inDays(start),
    end: inDays(start + 13),
    goal: '',
    state: 'closed',
    startedAt: Date.now() + start * day,
    closedAt: Date.now() + (start + 13) * day,
    committed,
    capacity: {},
    result: closedResult(committed, completed, start, 14),
  });
  const list: Sprint[] = [
    closed('s6', 6, -48, 24, 21),
    closed('s7', 7, -34, 30, 26),
    closed('s8', 8, -20, 32, 29),
    {
      id: 's9',
      name: 'Sprint 9',
      start: inDays(-6),
      end: inDays(7),
      goal: 'Stripe Elements live behind a flag for **EU shoppers**, and refunds from the back office.',
      state: 'active',
      startedAt: Date.now() - 6 * day,
      committed: 32,
      capacity: { 'p-mara': 10, 'p-tomasz': 12, 'p-kai': 6, you: 5, 'p-ines': 3 },
    },
    {
      id: 's10',
      name: 'Sprint 10',
      start: inDays(8),
      end: inDays(21),
      goal: 'Ready for the spring sale: load tested, retries on every webhook.',
      state: 'planned',
      capacity: { 'p-mara': 10, 'p-tomasz': 12, 'p-kai': 8, you: 5, 'p-ines': 3 },
    },
  ];
  const current = ['t1', 't1a', 't1b', 't1c', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't13', 't15'];
  const next = ['t10', 't16', 't17'];
  // When the current sprint's done tasks got to done, in days ago.
  const doneAgo: Record<string, number> = { t1a: 4, t13: 5, t15: 2 };
  const tasks = project.tasks.map((t) => {
    const sprintId = [
      { id: 's9', has: current.includes(t.id) },
      { id: 's10', has: next.includes(t.id) },
      { id: 's8', has: t.id === 't14' },
    ].find((s) => s.has)?.id;
    const ago = doneAgo[t.id];
    return {
      ...t,
      sprintId,
      ...(ago === undefined
        ? {}
        : {
            activity: [
              { at: Date.now() - ago * day - 3 * hour, actor: 'you', action: 'status', from: 'inReview', to: 'done' },
            ],
          }),
    };
  });
  return { ...project, tasks, sprints: { enabled: true, list } };
}

function rawProjects(): Project[] {
  return [
    {
      id: 'sample-checkout',
      // Shared with the team on Halden's sync server: members, a request and a claim in the browser preview.
      shared: { server: 'https://sync.halden.dev', id: 'halden-store' },
      name: 'Halden Store',
      description: storeDescription,
      createdAt: Date.now() - 80 * day,
      time: timeLog(1),
      timeDetail: timeDetailLog(),
      // Its own Sentry project's token over the one for all projects, PostHog and Cloudflare for it alone.
      integrations: [
        { id: 'sentry', keys: ['SENTRY_AUTH_TOKEN'] },
        { id: 'posthog', keys: ['POSTHOG_API_KEY'] },
        { id: 'cloudflare', keys: ['CLOUDFLARE_API_TOKEN'] },
      ],
      history: [
        { at: Date.now() - 60 * day, actor: 'you', action: 'serviceAdded', to: 'Web app' },
        { at: Date.now() - 60 * day, actor: 'you', action: 'serviceAdded', to: 'Payments API' },
        { at: Date.now() - 41 * day, actor: 'you', action: 'serviceAdded', to: 'Email worker' },
        { at: Date.now() - 12 * day, actor: 'you', action: 'description' },
        {
          at: Date.now() - 2 * day,
          actor: 'you',
          action: 'setting',
          from: 'agent.default',
          to: 'agent.default: claude',
        },
      ],
      // A saved view focused on the checkout epic: its sub-tasks alone, each with its own nested.
      views: [
        {
          id: 'v-checkout',
          name: 'Checkout epic',
          layout: 'board',
          filter: { parents: ['t1'] },
          groupBy: null,
          subTasks: 'nested',
        },
      ],
      // Its own properties: the markets a task is for, and how critical a service is. A task shows its services'
      // values too, as "Market (via services)".
      properties: [
        {
          id: 'market',
          name: 'Market',
          type: 'multiSelect',
          options: [
            { id: 'eu', name: 'EU', colour: 'accent' },
            { id: 'uk', name: 'UK', colour: 'series-5' },
            { id: 'us', name: 'US', colour: 'series-2' },
          ],
        },
        {
          id: 'tier',
          name: 'Tier',
          type: 'select',
          options: [
            { id: 'tier1', name: 'Tier 1', colour: 'danger' },
            { id: 'tier2', name: 'Tier 2', colour: 'warning' },
            { id: 'tier3', name: 'Tier 3' },
          ],
        },
      ],
      services: [
        {
          ...service('s1', 'Web app', 'https://github.com/halden/store-web', `${HOME}/dev/halden-store`),
          properties: { market: ['eu', 'uk', 'us'], tier: ['tier1'] },
        },
        {
          ...service('s2', 'Payments API', 'https://github.com/halden/payments-api'),
          properties: { market: ['eu', 'us'], tier: ['tier1'] },
        },
        {
          ...service('s3', 'Email worker', 'https://gitlab.com/halden/store/email-worker'),
          properties: { market: ['eu'], tier: ['tier3'] },
        },
      ],
      tasks: [
        task('t1', 'Wire Stripe Elements into the checkout form', 'inProgress', {
          type: 'epic',
          size: 'L',
          assignees: ['p-mara'],
          tags: ['payments'],
          ...p('high'),
          version: '2.5.0',
          services: ['s1'],
          description: stripeTask,
          properties: { market: ['eu', 'uk'] },
          pullRequest: 'https://github.com/halden/store-web/pull/231',
          due: inDays(4),
          // The Payment Element confirms Payment Intents, not Charges.
          blockedBy: ['t14'],
        }),
        task('t1a', 'Payment Element in place of the card input', 'done', {
          size: 'S',
          assignees: ['p-mara'],
          services: ['s1'],
          parentId: 't1',
        }),
        task('t1b', 'Apple Pay button', 'inProgress', { size: 'M', services: ['s1'], parentId: 't1' }),
        task('t1c', '3-D Secure challenge', 'todo', {
          size: 'S',
          assignees: ['p-tomasz'],
          services: ['s1'],
          parentId: 't1',
        }),
        task('t1c1', 'Test cards for each bank flow', 'todo', {
          type: 'chore',
          size: 'S',
          services: ['s1'],
          parentId: 't1c',
        }),
        task('t2', 'Idempotency keys on payment intents', 'inReview', {
          type: 'improvement',
          size: 'M',
          assignees: ['p-tomasz'],
          tags: ['payments', 'backend'],
          ...p('urgent'),
          version: '2.5.0',
          services: ['s2'],
          properties: { market: ['us'] },
          pullRequest: 'https://github.com/halden/payments-api/pull/88',
        }),
        task('t3', 'Partial refunds from the back office', 'inProgress', {
          size: 'M',
          assignees: ['p-tomasz'],
          description: `Refund part of an order from the back office.

- [x] Refund amount field, capped at what was paid
- [x] Payments API: refund endpoint with an idempotency key
- [ ] Receipt email says what was refunded`,
          ...p('medium'),
          version: '2.5.0',
          services: ['s2', 's1'],
          due: inDays(3),
          pullRequest: 'https://github.com/halden/payments-api/pull/91',
          // Marc's Claude took it from the shared board: its moves show under his name.
          activity: [
            { at: Date.now() - 2 * day, actor: 'jules', action: 'created' },
            { at: Date.now() - 50 * 60_000, actor: 'marc/claude', action: 'status', from: 'todo', to: 'inProgress' },
          ],
        }),
        task('t4', 'Receipt email in the shopper’s language', 'inReview', {
          type: 'bug',
          size: 'S',
          assignees: ['p-kai'],
          ...p('medium'),
          version: '2.5.0',
          services: ['s3'],
          due: inDays(6),
          // The email worker is on GitLab: a merge request, its pipeline watched like GitHub's checks.
          pullRequest: 'https://gitlab.com/halden/store/email-worker/-/merge_requests/17',
        }),
        task('t5', 'Coupon codes at checkout', 'waitingForMerge', {
          size: 'S',
          assignees: ['p-kai', 'p-copilot'],
          ...p('medium'),
          version: '2.5.0',
          services: ['s1'],
          pullRequest: 'https://github.com/halden/store-web/pull/212',
        }),
        task('t6', 'Tax per country, from the shipping address', 'inTesting', {
          size: 'M',
          assignees: ['p-tomasz'],
          ...p('high'),
          version: '2.5.0',
          services: ['s2'],
          pullRequest: 'https://github.com/halden/payments-api/pull/87',
        }),
        task('t7', 'Address autocomplete', 'inTesting', {
          type: 'improvement',
          size: 'S',
          assignees: ['p-kai'],
          ...p('low'),
          version: '2.5.0',
          services: ['s1'],
          pullRequest: 'https://github.com/halden/store-web/pull/219',
        }),
        task('t8', 'Load test at 5× the Black Friday peak', 'todo', {
          type: 'chore',
          size: 'M',
          assignees: ['you'],
          tags: ['performance'],
          ...p('high'),
          // Retries under load would charge twice without them.
          blockedBy: ['t2'],
          version: '2.5.0',
          services: ['s2'],
        }),
        task('t9', 'Decide on the PayPal fallback', 'todo', {
          type: 'chore',
          size: 'XS',
          assignees: ['you'],
          tags: ['decision'],
          ...p('low'),
          due: inDays(-1),
        }),
        task('t10', 'Saved cards for returning shoppers', 'backlog', {
          size: 'M',
          version: '2.6.0',
          services: ['s1', 's2'],
        }),
        task('t11', 'Klarna in Germany and Sweden', 'backlog', {
          size: 'L',
          // Klarna comes as a payment method of the Payment Element.
          blockedBy: ['t1'],
          version: '2.6.0',
          services: ['s2'],
        }),
        task('t12', 'Gift cards', 'draft', { size: 'L', assignees: ['p-ines'], tags: ['design'], services: ['s1'] }),
        task('t13', 'Checkout mockups review', 'done', {
          size: 'XS',
          type: 'chore',
          assignees: ['p-ines', 'you'],
          version: '2.5.0',
          services: ['s1'],
        }),
        task('t14', 'Payment Intents in place of Charges', 'done', {
          size: 'L',
          type: 'improvement',
          assignees: ['p-tomasz'],
          ...p('high'),
          version: '2.5.0',
          services: ['s2'],
          pullRequest: 'https://github.com/halden/payments-api/pull/79',
        }),
        task('t15', 'One-page checkout layout', 'done', {
          size: 'M',
          assignees: ['p-mara'],
          version: '2.5.0',
          services: ['s1'],
          pullRequest: 'https://github.com/halden/store-web/pull/204',
        }),
        task('t16', 'Checkout end-to-end tests on Safari', 'todo', {
          type: 'chore',
          size: 'S',
          tags: ['testing'],
          ...p('medium'),
          version: '2.5.0',
          services: ['s1'],
        }),
        task('t17', 'Webhook retries with backoff', 'todo', {
          properties: { market: ['us'] },
          type: 'improvement',
          size: 'M',
          tags: ['payments', 'backend'],
          ...p('high'),
          version: '2.5.0',
          services: ['s2'],
        }),
      ],
      website: 'https://store.halden.dev/',
      railwayProjectId: 'rw-halden-store',
      // The views it added from the gallery, beyond the core ones.
      addons: ['releases', 'memory', 'automations', 'skills', 'design', 'railway', 'docker'],
      icon: ICONS.store,
      path: `${HOME}/dev/halden-store`,
      banner: pattern('rings', 'teal'),
      workspace: null,
      settings: { 'board.wipLimits': { inProgress: 5, inTesting: 2 } },
    },
    {
      id: 'sample-tidewater',
      name: 'Tidewater',
      addons: ['releases', 'memory', 'automations', 'skills'],
      description:
        'The surf school booking app: lessons, board rentals and the tide charts, on iOS and Android. **1.0 in the App Store on January 15.**',
      createdAt: Date.now() - 50 * day,
      time: timeLog(2),
      timeDetail: hoursLog(2),
      // The surf school's own GitHub organization, followed: its repositories are cloned side by side in one folder.
      org: { provider: 'github', login: 'tidewater-surf', linkedAt: Date.now() - 30 * day, dismissed: [] },
      parentFolder: true,
      services: [
        service(
          'm1',
          'Mobile app',
          'https://github.com/tidewater-surf/tidewater-app',
          `${HOME}/dev/tidewater/tidewater-app`,
        ),
        service(
          'm2',
          'Bookings API',
          'https://github.com/tidewater-surf/bookings-api',
          `${HOME}/dev/tidewater/bookings-api`,
        ),
        service('m3', 'Push notifications', 'https://github.com/tidewater-surf/tidewater-push'),
      ],
      tasks: [
        task('m-t1', 'Offline bookings, synced when back online', 'inProgress', {
          size: 'L',
          ...p('high'),
          version: '1.0.0',
          services: ['m1', 'm2'],
        }),
        task('m-t2', 'Tide chart for the next seven days', 'inReview', {
          size: 'M',
          ...p('medium'),
          version: '1.0.0',
          services: ['m1'],
          pullRequest: 'https://github.com/tidewater-surf/tidewater-app/pull/64',
        }),
        task('m-t3', 'Reminder the evening before a lesson', 'todo', {
          size: 'S',
          ...p('medium'),
          version: '1.0.0',
          services: ['m3'],
        }),
        task('m-t4', 'App Store screenshots and privacy labels', 'todo', {
          size: 'S',
          ...p('urgent'),
          version: '1.0.0',
          due: inDays(9),
        }),
        task('m-t8', 'Cancel a lesson up to a day before', 'testFlight', {
          size: 'M',
          ...p('high'),
          version: '1.0.0',
          services: ['m1', 'm2'],
        }),
        // Done in a multi-repo session: a pull request in each repository.
        task('m-t5', 'Sign in with Apple', 'done', {
          size: 'M',
          version: '1.0.0',
          services: ['m1', 'm2'],
          pullRequest: 'https://github.com/tidewater-surf/tidewater-app/pull/58',
          pullRequests: [
            'https://github.com/tidewater-surf/tidewater-app/pull/58',
            'https://github.com/tidewater-surf/bookings-api/pull/31',
          ],
        }),
        task('m-t6', 'Board rental with a deposit', 'backlog', { size: 'L', version: '1.1.0', services: ['m1', 'm2'] }),
        task('m-t7', 'Wetsuit sizes in the booking form', 'backlog', { size: 'XS', services: ['m1'] }),
      ],
      // A mobile team's own columns: builds go through TestFlight before the App Store.
      workflow: [
        { id: 'backlog', name: 'Backlog', category: 'backlog' },
        { id: 'draft', name: 'Draft', category: 'backlog', hidden: true },
        { id: 'todo', name: 'Todo', category: 'todo' },
        { id: 'inProgress', name: 'In progress', category: 'started' },
        { id: 'inReview', name: 'Code review', category: 'review' },
        { id: 'testFlight', name: 'On TestFlight', category: 'review', colour: 'series-2' },
        { id: 'done', name: 'In the App Store', category: 'done' },
      ],
      website: 'https://tidewater.surf/',
      icon: ICONS.tidewater,
      path: `${HOME}/dev/tidewater`,
      banner: pattern('waves', 'blue'),
      workspace: null,
      // Offline bookings touch the app and the API: one multi-repo session, a worktree of each on one branch.
      sessionGroups: [
        {
          id: TIDEWATER_GROUP,
          name: 'Offline bookings',
          path: `${SESSIONS}/tidewater/offline-bookings`,
          branch: 'offline-bookings',
          createdAt: Date.now() - 3 * hour,
          taskId: 'm-t1',
          agent: 'claude',
          focus: 'm1',
        },
      ],
      sessions: [
        { path: `${SESSIONS}/tidewater/offline-bookings/tidewater-app`, serviceId: 'm1', groupId: TIDEWATER_GROUP },
        { path: `${SESSIONS}/tidewater/offline-bookings/bookings-api`, serviceId: 'm2', groupId: TIDEWATER_GROUP },
      ],
    },
    {
      id: 'sample-atlas',
      name: 'Atlas',
      description: 'Halden’s developer portal: the guides, the API reference and the search across both.',
      createdAt: Date.now() - 120 * day,
      time: timeLog(3),
      timeDetail: hoursLog(3),
      services: [
        service('a1', 'Docs site', 'https://github.com/halden/atlas'),
        service('a2', 'Search indexer', 'https://github.com/halden/atlas-search'),
      ],
      tasks: [
        task('a-t1', 'Search v2: typo tolerance and synonyms', 'inProgress', {
          size: 'L',
          ...p('high'),
          version: '3.2.0',
          services: ['a2'],
        }),
        task('a-t2', 'API reference from the OpenAPI file', 'inTesting', {
          size: 'M',
          ...p('medium'),
          version: '3.2.0',
          services: ['a1'],
          pullRequest: 'https://github.com/halden/atlas/pull/310',
        }),
        task('a-t3', 'Dark mode for code samples', 'todo', {
          size: 'S',
          ...p('low'),
          version: '3.2.0',
          services: ['a1'],
        }),
        task('a-t4', 'Broken links checker in CI', 'done', { size: 'XS', version: '3.1.0', services: ['a1'] }),
      ],
      website: 'https://docs.halden.dev/',
      icon: ICONS.atlas,
      path: `${HOME}/dev/atlas`,
      banner: pattern('grid', 'orange'),
      workspace: null,
    },
    {
      id: 'sample-relay',
      name: 'Relay',
      description: 'The platform under every Halden product: environments, deploys and the release bot.',
      createdAt: Date.now() - 200 * day,
      time: timeLog(4),
      timeDetail: hoursLog(4),
      services: [
        service('r1', 'Infrastructure', 'https://gitlab.com/halden/platform/infra'),
        service('r2', 'Release bot', 'https://github.com/halden/release-bot'),
      ],
      tasks: [
        task('r-t1', 'Preview environment for every pull request', 'inProgress', {
          size: 'L',
          ...p('medium'),
          assignees: ['you'],
          version: '0.9.0',
          services: ['r1'],
        }),
        task('r-t2', 'Release notes written from the merged pull requests', 'todo', {
          size: 'M',
          ...p('low'),
          version: '0.9.0',
          services: ['r2'],
        }),
        task('r-t3', 'Postgres 17 on staging', 'done', { size: 'S', version: '0.8.0', services: ['r1'] }),
      ],
      website: null,
      icon: ICONS.relay,
      path: `${HOME}/dev/relay`,
      banner: pattern('dots', 'purple'),
      workspace: null,
    },
  ];
}

/**
 * AVA Code's own project, as its maker runs it in AVA: the board its agents work from, and the experimental builds
 * released from it every few hours. Shown only when asked for (`ava.sample.dogfood`), for the website's clip on how
 * AVA builds itself: the Halden demo stays as it is.
 */
export function sampleAvaProject(): Project {
  const app = service('ava', 'AVA Code', 'https://github.com/TheoBIET/AVA-Code', `${HOME}/dev/ava-code`);
  const s = { services: ['ava'] };
  const by = (actor: string, from: TaskStatus, to: TaskStatus, ago: number) => ({
    at: Date.now() - ago,
    actor,
    action: 'status' as const,
    from,
    to,
  });
  const tasks: Task[] = [
    task('ava-1', 'Demo clips of the 10x features for the website', 'inProgress', {
      size: 'M',
      ...s,
      type: 'chore',
      ...p('high'),
      version: '0.5.0-exp.7',
      tags: ['website'],
      activity: [by('Developer', 'todo', 'inProgress', 40 * 60_000)],
    }),
    task('ava-2', 'Members an agent starts run in their own session', 'done', {
      size: 'S',
      ...s,
      type: 'bug',
      ...p('urgent'),
      version: '0.5.0-exp.6',
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/318',
      activity: [
        by('Developer', 'todo', 'inProgress', 3 * hour),
        by('Developer', 'inProgress', 'inReview', 2 * hour),
        by('Code Reviewer', 'inReview', 'inTesting', 100 * 60_000),
        by('you', 'inTesting', 'done', 70 * 60_000),
      ],
    }),
    task('ava-3', 'The tab strip is the top row, + after the last tab', 'done', {
      size: 'S',
      ...s,
      type: 'improvement',
      version: '0.5.0-exp.5',
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/316',
    }),
    task('ava-4', 'A Cloudflare tab: zone, DNS, R2 and deployments', 'done', {
      size: 'L',
      ...s,
      version: '0.5.0-exp.4',
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/314',
    }),
    task('ava-5', 'Railway: the environment as a canvas', 'done', {
      size: 'L',
      ...s,
      version: '0.5.0-exp.4',
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/313',
    }),
    task('ava-6', 'A per-project orchestrator that starts members', 'done', {
      size: 'XL',
      ...s,
      ...p('high'),
      version: '0.5.0-exp.3',
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/311',
    }),
    task('ava-7', 'Tasks that block others', 'inTesting', {
      size: 'M',
      ...s,
      description: `A task can wait on others: its card says what blocks it, and an agent does not start it before they are done.

- *Blocked by* in the task's Dependencies, from this board or a linked one
- \`list_tasks\` tells agents which tasks are blocked, and by what`,
      version: '0.5.0-exp.7',
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/320',
      activity: [
        by('Developer', 'inProgress', 'inReview', 50 * 60_000),
        by('Code Reviewer', 'inReview', 'inTesting', 30 * 60_000),
      ],
    }),
    task('ava-8', 'Each session has its own tabs', 'inTesting', {
      size: 'M',
      ...s,
      type: 'improvement',
      version: '0.5.0-exp.7',
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/319',
    }),
    task('ava-9', 'Shared boards keep their services and deletes', 'inReview', {
      size: 'S',
      ...s,
      type: 'bug',
      ...p('high'),
      version: '0.5.0-exp.7',
      tags: ['sync'],
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/321',
    }),
    task('ava-10', 'Home chat: pin a conversation', 'todo', { size: 'S', ...s, ...p('medium'), tags: ['chat'] }),
    task('ava-11', 'Windows build', 'todo', { size: 'XL', ...s, ...p('low'), type: 'chore' }),
    task('ava-12', 'A public link to the profile page', 'backlog', { size: 'S', ...s, tags: ['profile'] }),
    task('ava-13', 'Linux: AppImage updates in place', 'backlog', {
      size: 'M',
      ...s,
      type: 'improvement',
      tags: ['linux'],
    }),
    task('ava-14', 'Keys in ~/.ava/config.json, not the keychain', 'done', {
      size: 'S',
      ...s,
      type: 'bug',
      version: '0.5.0-exp.2',
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/309',
    }),
  ];
  return {
    id: 'sample-ava',
    key: 'AVA',
    name: 'AVA Code',
    description:
      'The collaborative agentic OS, **built with itself**: this board is where its agents get their work, and every few hours what they finished goes out as an experimental build.',
    createdAt: Date.now() - 70 * day,
    time: timeLog(2),
    timeDetail: hoursLog(2),
    services: [app],
    tasks: tasks.map((t, i) => ({ ...t, number: 412 + i })),
    website: 'https://meetava.dev/',
    icon: ICONS.ava,
    path: `${HOME}/dev/ava-code`,
    banner: pattern('rings', 'purple'),
    workspace: null,
    settings: { 'board.wipLimits': { inProgress: 4 } },
  };
}

function session(
  folder: string,
  name: string,
  agent: 'claude' | 'codex' | null,
  fields: Partial<Session> & { subject: string; ago: number },
): Session {
  const branch = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const { subject, ago, ...rest } = fields;
  return {
    id: crypto.randomUUID(),
    name,
    path: `${SESSIONS}/${folder}/${branch}`,
    branch,
    base: 'main',
    createdAt: Date.now() - ago - 2 * hour,
    taskId: null,
    agent,
    changes: 0,
    ahead: 0,
    behind: 0,
    lastCommit: { subject, time: Date.now() - ago },
    state: 'active',
    missing: false,
    ...rest,
  };
}

/**
 * A multi-repo session as the sidebar reads it: one entry, its repositories inside, with the numbers added up (changes
 * and ahead summed, behind the largest, the newest commit), as `session_groups::aggregate` does.
 */
function multiRepo(
  folder: string,
  name: string,
  agent: 'claude' | 'codex' | null,
  id: string,
  fields: Partial<Session> & { members: Session[] },
): Session {
  const members = fields.members;
  const newest = [...members].sort((a, b) => (b.lastCommit?.time ?? 0) - (a.lastCommit?.time ?? 0))[0];
  const own = session(folder, name, agent, { subject: '', ago: 0 });
  return {
    ...own,
    id,
    base: null,
    changes: members.reduce((n, m) => n + m.changes, 0),
    ahead: members.reduce((n, m) => n + m.ahead, 0),
    behind: Math.max(0, ...members.map((m) => m.behind)),
    lastCommit: newest?.lastCommit ?? null,
    ...fields,
  };
}

/** The sessions (git worktrees) of each project, by the name of its folder. */
export const sampleSessions: Record<string, Session[]> = {
  // AVA Code's own sessions, in the dogfood demo: its agents at work on its board's tasks.
  'ava-code': [
    session('ava-code', 'Demo clips', 'claude', {
      taskId: 'ava-1',
      memberId: 'm-ava-dev',
      origin: 'member',
      changes: 9,
      ahead: 3,
      subject: 'showcase: a capture per clip',
      ago: 12 * 60_000,
    }),
    session('ava-code', 'Shared boards', 'codex', {
      taskId: 'ava-9',
      memberId: 'm-ava-review',
      origin: 'member',
      ahead: 2,
      subject: 'sync: refused changes show on the board',
      ago: 35 * 60_000,
    }),
    session('ava-code', 'Blocked by', 'claude', {
      taskId: 'ava-7',
      state: 'merged',
      subject: 'tasks: tasks that block others',
      ago: 55 * 60_000,
    }),
  ],
  'halden-store': [
    session('halden-store', 'Stripe Elements', 'claude', {
      taskId: 't1',
      changes: 3,
      ahead: 4,
      subject: 'Payment Element in place of the card input',
      ago: 25 * 60_000,
      // Claude Code's own /goal checks it; AVA counts the checks.
      goal: {
        text: 'Checkout e2e passes on Safari and Chrome with the Payment Element',
        native: true,
        agent: 'claude',
        setAt: Date.now() - 48 * 60_000,
        turns: 3,
        maxTurns: 8,
        status: 'active',
        last: 'Payment Element renders on both; 2 of 9 checkout specs still fail on Safari (3-D Secure frame).',
        updatedAt: Date.now() - 6 * 60_000,
      },
    }),
    // The team's Developer works here: its face shows, Claude Code in its badge.
    session('halden-store', 'Apple Pay', 'claude', {
      taskId: 't1b',
      memberId: 'm-dev',
      origin: 'member',
      changes: 2,
      ahead: 1,
      subject: 'Apple Pay button on the payment step',
      ago: 9 * 60_000,
    }),
    // The Stripe Elements session's children (lib/sampleDelegations.ts): they nest under it.
    session('halden-store', '3-D Secure challenge', 'codex', {
      taskId: 't1c',
      ahead: 2,
      subject: '3-D Secure: handleNextAction on requires_action',
      ago: 80 * 60_000,
      base: 'stripe-elements',
      origin: 'delegation',
    }),
    session('halden-store', 'Wallet buttons', 'claude', {
      changes: 4,
      subject: 'Express Checkout buttons above the Payment Element',
      ago: 2 * 60_000,
      base: 'stripe-elements',
      origin: 'delegation',
      touchedAt: Date.now() - 40_000,
    }),
    session('halden-store', 'Payment error messages', 'codex', {
      changes: 3,
      ahead: 1,
      subject: 'Decline codes mapped to the design doc copy',
      ago: 31 * 60_000,
      base: 'stripe-elements',
      origin: 'delegation',
    }),
    session('halden-store', 'Partial refunds', 'codex', {
      taskId: 't3',
      changes: 1,
      ahead: 6,
      subject: 'Refunds: partial amounts and the webhook',
      ago: 3 * hour,
      // Codex has no /goal: AVA re-prompts it at each turn's end.
      goal: {
        text: 'Refund webhook tests green, including partial refunds over two payouts',
        native: false,
        agent: 'codex',
        setAt: Date.now() - 2 * hour,
        turns: 4,
        maxTurns: 8,
        status: 'active',
        last: 'Partial refunds split across payouts now; the duplicate-event test still fails.',
        updatedAt: Date.now() - 11 * 60_000,
      },
    }),
    session('halden-store', 'Idempotency keys', 'claude', {
      taskId: 't2',
      ahead: 3,
      behind: 1,
      subject: 'Store the idempotency key with the intent',
      ago: 20 * hour,
    }),
    // An agent AVA started on a failing check: the agents' filter shows it.
    session('halden-store', 'Flaky checkout spec', 'codex', {
      origin: 'ci',
      ahead: 1,
      subject: 'checkout.spec: wait for the Payment Element frame',
      ago: 50 * 60_000,
    }),
    session('halden-store', 'Coupon codes', 'claude', {
      state: 'merged',
      subject: 'Percentage and fixed coupons at checkout',
      ago: 2 * 24 * hour,
    }),
    session('halden-store', 'Tax rounding', null, {
      state: 'stale',
      ahead: 2,
      behind: 14,
      subject: 'Round tax per line, not per order',
      ago: 23 * 24 * hour,
    }),
    // The nightly dependency run's session, left as it was: idle, it folds into Inactive.
    session('halden-store', 'Dependency bumps', 'claude', {
      origin: 'run',
      ahead: 1,
      subject: 'Bump stripe-node to 19.2',
      ago: 3 * 24 * hour,
    }),
  ],
  // Tidewater's offline bookings touch its two clones: one multi-repo session, a worktree of each in one folder.
  tidewater: [
    multiRepo('tidewater', 'Offline bookings', 'claude', TIDEWATER_GROUP, {
      taskId: 'm-t1',
      focus: 'm1',
      members: [
        session('tidewater/offline-bookings', 'tidewater-app', null, {
          serviceId: 'm1',
          changes: 7,
          ahead: 2,
          subject: 'Queue bookings made offline',
          ago: 40 * 60_000,
        }),
        session('tidewater/offline-bookings', 'bookings-api', null, {
          serviceId: 'm2',
          changes: 2,
          ahead: 3,
          subject: 'Accept a batch of offline bookings',
          ago: 2 * hour,
        }),
      ],
      // The API publishes the app's bookings client: the app runs against the session's branch of it.
      links: [
        {
          library: 'bookings-api',
          consumer: 'tidewater-app',
          package: '@tidewater/bookings-client',
          kind: 'node',
          manager: 'pnpm',
          state: 'linked',
          reason: null,
          byHand: `rm -rf ${SESSIONS}/tidewater/offline-bookings/tidewater-app/node_modules/@tidewater/bookings-client && ln -s ${SESSIONS}/tidewater/offline-bookings/bookings-api ${SESSIONS}/tidewater/offline-bookings/tidewater-app/node_modules/@tidewater/bookings-client`,
        },
      ],
    }),
  ],
  atlas: [
    session('atlas', 'Search v2', 'claude', {
      taskId: 'a-t1',
      changes: 2,
      ahead: 1,
      subject: 'Typo tolerance in the ranking',
      ago: 9 * 60_000,
    }),
  ],
  relay: [],
};

/** The agents running now, as the status bar and the home find them. */
export const sampleAgents: { kind: 'claude' | 'codex'; cwd: string; elapsed: number; cpu: number; memory: number }[] = [
  { kind: 'claude', cwd: `${SESSIONS}/halden-store/stripe-elements`, elapsed: 3_811, cpu: 12.3, memory: 1.24e9 },
  { kind: 'claude', cwd: `${SESSIONS}/halden-store/apple-pay`, elapsed: 1_250, cpu: 8.4, memory: 930e6 },
  { kind: 'codex', cwd: `${SESSIONS}/halden-store/partial-refunds`, elapsed: 11_400, cpu: 0.4, memory: 412e6 },
  { kind: 'claude', cwd: `${SESSIONS}/tidewater/offline-bookings`, elapsed: 1_460, cpu: 6.1, memory: 860e6 },
  { kind: 'claude', cwd: `${SESSIONS}/atlas/search-v2`, elapsed: 430, cpu: 2.2, memory: 540e6 },
];

/** Files whose contents the demo shows as they are; the others are made up from their extension. */
export const sampleTexts: Record<string, string> = {
  // Merged from main while the Stripe Elements session changed the same lines: one conflict to resolve, diff3 style.
  'apps/web/src/checkout/stripe.ts': `import { loadStripe, type Stripe } from '@stripe/stripe-js';

let stripe: Promise<Stripe | null> | null = null;

/** Stripe.js, loaded once, in the shop's locale. */
export function getStripe(locale: string): Promise<Stripe | null> {
<<<<<<< stripe-elements
  stripe ??= loadStripe(import.meta.env.VITE_STRIPE_KEY, {
    locale: locale === 'fr' ? 'fr' : 'auto',
    betas: ['elements_enable_deferred_intent_beta_1'],
  });
||||||| 8f3c2d1
  stripe ??= loadStripe(import.meta.env.VITE_STRIPE_KEY, { locale: 'auto' });
=======
  stripe ??= loadStripe(import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY, {
    locale: locale === 'fr' ? 'fr' : 'auto',
    apiVersion: '2026-11-17',
  });
>>>>>>> main
  return stripe;
}

/** Amounts as Stripe wants them: integer cents. */
export const toCents = (amount: number) => Math.round(amount * 100);
`,
  'apps/web/src/checkout/CheckoutForm.tsx': `import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { useState } from 'react';

import { CouponField } from './CouponField';
import { confirmPayment, type Cart } from './pay';
import { stripe } from './stripe';

type Props = { cart: Cart; clientSecret: string; onPaid: (orderId: string) => void };

/** The checkout's payment step: Stripe's Payment Element, the coupon, and the button. */
export function CheckoutForm({ cart, clientSecret, onPaid }: Props) {
  return (
    <Elements stripe={stripe} options={{ clientSecret, appearance: { theme: 'flat' } }}>
      <PaymentStep cart={cart} onPaid={onPaid} />
      <OrderSummary cart={cart} />
    </Elements>
  );
}

function PaymentStep({ cart, onPaid }: Omit<Props, 'clientSecret'>) {
  const stripe = useStripe();
  const elements = useElements();
  const [coupon, setCoupon] = useState(cart.coupon ?? '');
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!stripe || !elements) return;
    setPaying(true);
    setError(null);
    // 3-D Secure, when the bank asks for it, happens inside confirmPayment.
    const result = await confirmPayment(stripe, elements, { cartId: cart.id, coupon });
    setPaying(false);
    if (result.ok) onPaid(result.orderId);
    else setError(result.message);
  }

  return (
    <form onSubmit={submit} className="checkout">
      <PaymentElement options={{ layout: 'tabs' }} />
      <CouponField value={coupon} onChange={setCoupon} />
      {error && <p role="alert" className="checkout-error">{error}</p>}
      <button type="submit" disabled={!stripe || paying}>
        {paying ? 'Paying…' : \`Pay \${cart.total.formatted}\`}
      </button>
    </form>
  );
}

/** The order beside the form: its lines, the coupon's discount and the total, as the payment will charge it. */
function OrderSummary({ cart }: { cart: Cart }) {
  return (
    <aside className="checkout-summary" aria-label="Your order">
      <ul>
        {cart.lines.map((line) => (
          <li key={line.sku}>
            <span>
              {line.quantity} × {line.name}
            </span>
            <span>{line.total.formatted}</span>
          </li>
        ))}
      </ul>
      {cart.discount && (
        <p className="checkout-discount">
          {cart.coupon} <span>−{cart.discount.formatted}</span>
        </p>
      )}
      <p className="checkout-total">
        Total <strong>{cart.total.formatted}</strong>
      </p>
    </aside>
  );
}
`,
  'apps/web/src/checkout/pay.ts': `import type { Stripe, StripeElements } from '@stripe/stripe-js';

export type Money = { amount: number; formatted: string };
export type CartLine = { sku: string; name: string; quantity: number; total: Money };
export type Cart = { id: string; coupon: string | null; lines: CartLine[]; discount: Money | null; total: Money };

type Paid = { ok: true; orderId: string } | { ok: false; message: string };

/** Confirms the payment intent of the cart, once per idempotency key. */
export async function confirmPayment(
  stripe: Stripe,
  elements: StripeElements,
  { cartId, coupon }: { cartId: string; coupon: string },
): Promise<Paid> {
  const { error, paymentIntent } = await stripe.confirmPayment({
    elements,
    redirect: 'if_required',
    confirmParams: { return_url: \`\${location.origin}/orders/\${cartId}\` },
  });
  if (error) return { ok: false, message: error.message ?? 'The payment failed.' };
  const order = await fetch(\`/api/carts/\${cartId}/order\`, {
    method: 'POST',
    headers: { 'Idempotency-Key': paymentIntent.id },
    body: JSON.stringify({ coupon }),
  });
  return { ok: true, orderId: (await order.json()).id };
}
`,
  'README.md': `# Halden Store

The web store, its back office and the checkout they share.

- \`apps/web\`: the storefront (Next.js)
- \`apps/admin\`: orders and refunds
- \`packages/checkout\`: the payment flow

\`\`\`sh
pnpm install
pnpm dev
\`\`\`
`,
};

export const sampleFiles = [
  'apps/admin/package.json',
  'apps/admin/src/main.tsx',
  'apps/admin/src/orders/OrderList.tsx',
  'apps/admin/src/orders/RefundDialog.tsx',
  'apps/web/.next/cache',
  'apps/web/package.json',
  'apps/web/next.config.ts',
  'apps/web/public/logo.svg',
  'apps/web/src/app/layout.tsx',
  'apps/web/src/app/page.tsx',
  'apps/web/src/checkout/CheckoutForm.tsx',
  'apps/web/src/checkout/CouponField.test.tsx',
  'apps/web/src/checkout/CouponField.tsx',
  'apps/web/src/checkout/pay.test.ts',
  'apps/web/src/checkout/pay.ts',
  'apps/web/src/checkout/stripe.ts',
  'docs/architecture.md',
  'node_modules/react/index.js',
  'packages/checkout/package.json',
  'packages/checkout/src/index.ts',
  'packages/ui/package.json',
  'packages/ui/src/button.tsx',
  'packages/ui/src/input.tsx',
  'services/recommender/pyproject.toml',
  'services/recommender/recommender/ranking.py',
  'services/recommender/tests/test_ranking.py',
  '.env',
  '.gitignore',
  'AGENTS.md',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'README.md',
  'skills-lock.json',
  'turbo.json',
];

/** Eight days into the month, one value per day. */
export function sampleRailwayUsage(staging: boolean): RailwayUsage {
  const scale = staging ? 0.25 : 1;
  const wave = (base: number, swing: number) =>
    Array.from({ length: 9 }, (_, i) => (base + Math.sin(i * 1.3) * swing + i * swing * 0.1) * scale);
  const cpu = wave(0.42, 0.12);
  const memory = wave(1.35, 0.2);
  const networkTx = wave(2.1, 0.6);
  const cost = cpu.map(
    (c, i) => c * 1440 * (20 / 43200) + (memory[i] ?? 0) * 1440 * (10 / 43200) + (networkTx[i] ?? 0) * 0.05,
  );
  return {
    since: new Date(Date.now() - 8 * 86_400_000).toISOString(),
    cpu,
    memory,
    networkRx: wave(0.9, 0.3),
    networkTx,
    cost,
    totals: [
      { kind: 'cpu', used: 5200, cost: 2.41, estimated: 19400, estimatedCost: 8.99 },
      { kind: 'memory', used: 17800, cost: 4.12, estimated: 66100, estimatedCost: 15.3 },
      { kind: 'network', used: 21.4, cost: 1.07, estimated: 79.5, estimatedCost: 3.98 },
      { kind: 'disk', used: 3600, cost: 0.01, estimated: 13400, estimatedCost: 0.05 },
    ],
  };
}

/** The Halden Store demo project, the one the browser's Design view opens. */
export const SAMPLE_DESIGN_PROJECT = 'sample-checkout';

/**
 * The Halden Store's design canvas (`pnpm dev:web`): Inès's three checkout variants, each a Desktop frame with its Phone
 * twin, B picked, beside the checkout that is live today. Their pages are `public/design-demo/halden-store/`; the
 * comments' anchors are where those pages put the elements at 390 px.
 */
export function sampleCanvas(): Canvas {
  const pair = (id: string, name: string, url: string, x: number, y: number, z: number, extra: Partial<Frame>) => [
    { id, name, url, x, y, width: 1440, height: 900, z, ...extra },
    {
      id: `${id}-phone`,
      name: `${name} · Phone`,
      url,
      x: x + 1520,
      y,
      width: 390,
      height: 844,
      z: z + 1,
      twinOf: id,
      ...extra,
    },
  ];
  const variants = 'sec-checkout-variants';
  const live = 'sec-checkout-live';
  return {
    version: 1,
    background: 'auto',
    pages: [
      {
        id: 'page-checkout',
        name: 'Checkout',
        sections: [
          { id: variants, name: 'Checkout · 3 variants', x: 0, y: 0, width: 6098, height: 1028 },
          { id: live, name: 'Live', x: 0, y: 1188, width: 2038, height: 1028 },
        ],
        frames: [
          ...pair('checkout-a', 'A · Express', '/variants/checkout-a', 64, 64, 1, { section: variants, variant: 'A' }),
          ...pair('checkout-b', 'B · Steps', '/variants/checkout-b', 2094, 64, 3, { section: variants, variant: 'B' }),
          ...pair('checkout-c', 'C · Summary first', '/variants/checkout-c', 4124, 64, 5, {
            section: variants,
            variant: 'C',
          }),
          ...pair('checkout-live', 'Checkout', '/checkout', 64, 1252, 7, { section: live }),
        ],
        images: [],
      },
    ],
    picks: { [variants]: 'checkout-b' },
    comments: [
      {
        id: 'comment-apple-pay',
        frame: 'checkout-b-phone',
        anchor: {
          path: 'button[data-testid="pay"]',
          component: 'PayButton',
          owners: [],
          text: 'Pay 214,00 €',
          rect: { x: 35, y: 687, width: 320, height: 50 },
        },
        author: 'Inès',
        body: 'Apple Pay first on phone, please',
        at: Date.now() - 2 * hour,
        replies: [],
      },
      {
        id: 'comment-shipping-wrap',
        frame: 'checkout-c-phone',
        anchor: {
          path: 'div.line.shipping',
          component: 'ShippingLine',
          owners: [],
          text: 'Shipping · Standard delivery, 3–5 working days Free',
          rect: { x: 35, y: 275, width: 320, height: 57 },
        },
        author: 'Kai',
        body: 'Shipping line wraps at 390',
        at: Date.now() - 40 * 60_000,
        replies: [],
      },
    ],
    proofs: [],
  };
}

const SAMPLE_VAULT = `${HOME}/Documents/Halden Vault`;

const consolidationPrompt = `You are the curator of the agents' shared memory: the Obsidian vault in this folder ({{vault}}). AVA Code runs you every night, headless: nobody reads you live, so do the whole job, then end with a short summary of what changed.

Your role id is \`curator\`. Read \`AGENTS.md\` and \`skills/vault-memory/SKILL.md\` first: section 6 is your procedure.

Tonight, {{date}}: sort the inbox, fill each project's \`MEMORY.md\` index from its notes and logs, log the run in \`_meta/DREAMS.md\` and in today's journal. Do not commit: AVA syncs the vault.`;

const dependencyPrompt = `Check the dependencies of {{project.name}} (\`pnpm outdated\`, \`pnpm audit\`, \`cargo outdated\` where there is a Cargo.toml).

- A security advisory: a task in **Todo**, priority high, with the advisory's link.
- A major version behind on Stripe, React or Vite: a task in **Backlog**, with what the upgrade changes.
- Nothing else. Change no file and open no pull request.

End with one line per finding, or "Nothing to do".`;

const reviewPrompt = `You are the Code Reviewer of {{project.name}}. Review the pull request of {{task.key}}, “{{task.title}}”: {{task.pullRequest}}.

1. Read the diff with \`gh pr diff\` and the task's description.
2. Check it does what the task asks, and look for bugs, missing tests and anything that loses data.
3. Comment on the task (\`add_comment\` on the ava-boards server) with what must change, or that it can be merged.

Do not push commits.`;

/** The demo's automations: the memory's consolidation on Home, a nightly check and a reviewer on the Halden Store. */
export function sampleAutomations(): AutomationRecord[] {
  return [
    {
      id: 'auto-consolidation',
      name: 'Consolidate the memory',
      projectId: null,
      enabled: true,
      trigger: { kind: 'daily', at: '03:00' },
      action: {
        agent: 'claude',
        account: null,
        model: null,
        effort: null,
        place: 'vault',
        access: 'edit',
        prompt: consolidationPrompt,
        timeoutMinutes: 45,
        retries: 1,
        maxTurns: null,
        maxBudgetUsd: null,
      },
      createdAt: Date.now() - 20 * day,
      lastFired: Date.now() - 10 * hour,
      builtin: 'consolidation',
      precheck: { kind: 'none' },
    },
    {
      id: 'auto-dependencies',
      name: 'Dependency check',
      projectId: 'sample-checkout',
      enabled: true,
      trigger: { kind: 'weekly', at: '07:30', days: [0, 1, 2, 3, 4] },
      action: {
        agent: 'codex',
        account: null,
        model: 'gpt-5.5',
        effort: 'medium',
        place: 'project',
        access: 'readOnly',
        prompt: dependencyPrompt,
        timeoutMinutes: 20,
        retries: 1,
        maxTurns: null,
        maxBudgetUsd: null,
      },
      createdAt: Date.now() - 12 * day,
      lastFired: Date.now() - 6 * hour,
      builtin: null,
      precheck: { kind: 'outdatedDeps' },
    },
    // Made from the Issue triage template: it skips the mornings without a new issue.
    {
      id: 'auto-triage',
      name: 'Issue triage',
      projectId: 'sample-checkout',
      enabled: true,
      trigger: { kind: 'daily', at: '09:00' },
      action: {
        agent: 'claude',
        account: null,
        model: 'sonnet',
        effort: 'medium',
        place: 'project',
        access: 'full',
        prompt: parseTemplate('issue-triage', triageTemplate)?.prompt ?? '',
        timeoutMinutes: 20,
        retries: 0,
        maxTurns: null,
        maxBudgetUsd: null,
      },
      createdAt: Date.now() - 5 * day,
      lastFired: Date.now() - 2 * hour,
      builtin: null,
      precheck: { kind: 'newIssues' },
    },
    {
      id: 'auto-review',
      name: 'Code review',
      projectId: 'sample-checkout',
      enabled: true,
      trigger: { kind: 'taskEnters', status: 'inReview' },
      action: {
        agent: 'claude',
        account: null,
        model: 'opus',
        effort: 'high',
        place: 'project',
        access: 'full',
        prompt: reviewPrompt,
        timeoutMinutes: 30,
        retries: 0,
        maxTurns: 40,
        maxBudgetUsd: 5,
      },
      createdAt: Date.now() - 9 * day,
      lastFired: null,
      builtin: null,
      precheck: { kind: 'none' },
    },
    {
      id: 'auto-changelog',
      name: 'Weekly changelog',
      projectId: 'sample-tidewater',
      enabled: false,
      trigger: { kind: 'weekly', at: '16:00', days: [4] },
      action: {
        agent: 'claude',
        account: null,
        model: 'sonnet',
        effort: null,
        place: 'session',
        access: 'edit',
        prompt:
          'Write the week’s changelog of {{project.name}} in `CHANGELOG.md` from the merged pull requests, then commit it on this branch.',
        timeoutMinutes: 15,
        retries: 0,
        maxTurns: null,
        maxBudgetUsd: null,
      },
      createdAt: Date.now() - 30 * day,
      lastFired: Date.now() - 8 * day,
      builtin: null,
      precheck: { kind: 'newCommits' },
    },
    // Workflow rules: the forge moves Tidewater's tasks along its own columns, no agent.
    sampleRule('auto-testflight', 'Deployed to TestFlight → On TestFlight', {
      trigger: { kind: 'deployed', environment: 'testflight', outcome: 'succeeded' },
      boardActions: [
        { kind: 'move', status: 'testFlight' },
        { kind: 'comment', body: 'Build {{forge.commit}} is on TestFlight: try it on a phone.' },
      ],
    }),
    sampleRule('auto-app-store', 'Released → In the App Store', {
      trigger: { kind: 'released' },
      boardActions: [
        { kind: 'move', status: 'done' },
        { kind: 'removeTag', tag: 'beta' },
      ],
    }),
  ];
}

/** A workflow rule of Tidewater's: a forge event, board changes, no run. */
function sampleRule(
  id: string,
  name: string,
  rule: Pick<AutomationRecord, 'trigger' | 'boardActions'>,
): AutomationRecord {
  return {
    id,
    name,
    projectId: 'sample-tidewater',
    enabled: true,
    ...rule,
    runAgent: false,
    action: {
      agent: 'claude',
      account: null,
      model: null,
      effort: null,
      place: 'project',
      access: 'edit',
      prompt: '',
      timeoutMinutes: null,
      retries: 0,
      maxTurns: null,
      maxBudgetUsd: null,
    },
    createdAt: Date.now() - 6 * day,
    lastFired: null,
    builtin: null,
    precheck: { kind: 'none' },
  };
}

function sampleRun(fields: Partial<Run> & Pick<Run, 'id' | 'title' | 'agent'>, ago: number, minutes: number): Run {
  const startedAt = Date.now() - ago;
  return {
    status: 'done',
    projectId: null,
    automationId: null,
    taskId: null,
    model: null,
    place: 'project',
    cwd: null,
    branch: null,
    attempt: 1,
    createdAt: startedAt - 2_000,
    startedAt,
    endedAt: fields.status === 'running' ? null : startedAt + minutes * 60_000,
    prompt: '',
    result: null,
    error: null,
    costUsd: null,
    inputTokens: null,
    outputTokens: null,
    turns: null,
    conversation: null,
    ...fields,
  };
}

/** "Dec 12, 09:00", as prechecks.rs says when it compared from. */
function sinceLabel(at: number): string {
  const date = new Date(at);
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `${day}, ${date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

/** A start its automation's precheck skipped: no agent, no tokens (runs.rs `add_skip`). */
function sampleSkip(
  id: string,
  automationId: string,
  title: string,
  agent: Run['agent'],
  reason: string,
  ago: number,
  skips: number,
): Run {
  const at = Date.now() - ago;
  return {
    ...sampleRun({ id, title, agent, automationId, projectId: 'sample-checkout', result: reason }, ago, 0),
    status: 'skipped',
    attempt: 0,
    createdAt: at,
    startedAt: null,
    endedAt: at,
    skips,
  };
}

/** The demo's past runs, newest last as the backend keeps them. */
export function sampleRuns(): Run[] {
  const checkout = `${HOME}/dev/halden-store`;
  return [
    sampleRun(
      {
        id: 'run-t1',
        projectId: 'sample-checkout',
        title: 'Issue triage',
        agent: 'claude',
        model: 'sonnet',
        automationId: 'auto-triage',
        cwd: checkout,
        result:
          '| Issue | Kind | Size | Priority | Task |\n| --- | --- | --- | --- | --- |\n| #212 Apple Pay button missing on iPad | bug | S | high | STO-31 |\n| #213 Gift cards at checkout | feature | L | low | STO-32 |\n| #214 Card declined twice | bug | S | medium | duplicate of STO-6 |',
        costUsd: 0.38,
        inputTokens: 158_000,
        outputTokens: 4_100,
        turns: 14,
      },
      2 * day + 15 * hour,
      5,
    ),
    sampleRun(
      {
        id: 'run-c3',
        title: 'Consolidate the memory',
        agent: 'claude',
        automationId: 'auto-consolidation',
        place: 'vault',
        cwd: SAMPLE_VAULT,
        result:
          'Sorted 3 proposals: 2 added to the Halden Store index, 1 merged into `shared/conventions/payments.md`. Tidewater’s index got its goal and status.',
        costUsd: 0.74,
        inputTokens: 412_000,
        outputTokens: 9_800,
        turns: 31,
      },
      58 * hour,
      7,
    ),
    sampleRun(
      {
        id: 'run-c2',
        title: 'Consolidate the memory',
        agent: 'claude',
        automationId: 'auto-consolidation',
        place: 'vault',
        cwd: SAMPLE_VAULT,
        status: 'timedOut',
        attempt: 2,
        error: 'Stopped after 45 minutes.',
        costUsd: 1.12,
        turns: 64,
      },
      34 * hour,
      45,
    ),
    sampleRun(
      {
        id: 'run-d1',
        projectId: 'sample-checkout',
        title: 'Dependency check',
        agent: 'codex',
        model: 'gpt-5.5',
        automationId: 'auto-dependencies',
        cwd: checkout,
        result:
          '- `stripe` 17.4 → 18.0 (major): task STO-24 in Backlog\n- `vite` advisory GHSA-4r6h: task STO-25 in Todo, high',
        inputTokens: 186_000,
        outputTokens: 3_400,
        turns: 1,
      },
      30 * hour,
      4,
    ),
    sampleRun(
      {
        id: 'run-r1',
        projectId: 'sample-checkout',
        taskId: 't2',
        title: 'Code review · STO-6',
        agent: 'claude',
        model: 'opus',
        automationId: 'auto-review',
        cwd: checkout,
        result:
          'Two changes before merging: the idempotency key is built from the cart id alone, so a changed cart reuses it; and no test covers a retried request. Commented on STO-6.',
        costUsd: 1.86,
        inputTokens: 640_000,
        outputTokens: 12_400,
        turns: 22,
      },
      26 * hour,
      9,
    ),
    sampleRun(
      {
        id: 'run-c1',
        title: 'Consolidate the memory',
        agent: 'claude',
        automationId: 'auto-consolidation',
        place: 'vault',
        cwd: SAMPLE_VAULT,
        result:
          'Inbox empty. Filled the Atlas and Relay indexes from their notes (9 lines), fixed 2 links to renamed notes.',
        costUsd: 0.58,
        inputTokens: 350_000,
        outputTokens: 7_100,
        turns: 27,
      },
      10 * hour,
      6,
    ),
    // The Dependency check's precheck found pnpm up to date: no agent ran.
    sampleSkip(
      'run-d2',
      'auto-dependencies',
      'Dependency check',
      'codex',
      'dependencies up to date (pnpm)',
      6 * hour,
      1,
    ),
    // Two mornings without a new issue: one skipped run that counts them.
    sampleSkip(
      'run-t2',
      'auto-triage',
      'Issue triage',
      'claude',
      `no new issue since ${sinceLabel(Date.now() - 2 * day - 15 * hour)}`,
      2 * hour,
      2,
    ),
    sampleRun(
      {
        id: 'run-r2',
        projectId: 'sample-checkout',
        taskId: 't2',
        title: 'Code review · STO-6',
        agent: 'claude',
        model: 'opus',
        automationId: 'auto-review',
        cwd: checkout,
        status: 'running',
      },
      3 * 60_000,
      0,
    ),
    // A side question (/btw) on the Stripe Elements session, answered while its agent kept working.
    sampleRun(
      {
        id: 'run-aside-1',
        projectId: 'sample-checkout',
        title: 'Why does it keep the old CardElement behind a flag?',
        agent: 'claude',
        place: 'session',
        cwd: `${SESSIONS}/halden-store/stripe-elements`,
        branch: 'stripe-elements',
        aside: `${SESSIONS}/halden-store/stripe-elements`,
        result:
          'The flag is `checkout.paymentElement` in `apps/web/src/flags.ts`. The agent kept `CardElement` behind it so the **saved cards** path still works: `SavedCardPicker.tsx` mounts a `CardElement` for the CVC re-check, and the Payment Element has no CVC-only mode. Its plan (last message) is to drop the flag once saved cards move to `confirmCardPayment` with `payment_method`.',
        costUsd: 0.04,
        inputTokens: 21_400,
        outputTokens: 310,
        turns: 2,
      },
      14 * 60_000,
      1,
    ),
  ];
}

/** What a sample run's transcript shows. */
export function sampleTranscript(run: Run): RunEntry[] {
  if (run.automationId === 'auto-review') {
    return [
      { kind: 'attempt', text: 'Try 1' },
      { kind: 'tool', title: 'Bash', text: 'gh pr diff 231 --repo halden/store-web' },
      { kind: 'tool', title: 'Read', text: 'src/checkout/payment.ts' },
      {
        kind: 'text',
        text: 'The key is `cart:${cart.id}`: a cart edited after a failed payment would send a **different amount under the same key**, and Stripe answers with the first request’s result.',
      },
      { kind: 'tool', title: 'mcp__ava-boards__add_comment', text: 'STO-6' },
      ...(run.result ? [{ kind: 'text' as const, text: run.result }] : []),
    ];
  }
  if (run.automationId === 'auto-consolidation') {
    return [
      { kind: 'attempt', text: 'Try 1' },
      { kind: 'tool', title: 'Read', text: 'skills/vault-memory/SKILL.md' },
      { kind: 'tool', title: 'Glob', text: 'inbox/*.md' },
      { kind: 'tool', title: 'Edit', text: 'projects/halden-store/MEMORY.md' },
      { kind: 'tool', title: 'Edit', text: '_meta/DREAMS.md' },
      ...(run.error ? [{ kind: 'error' as const, text: run.error }] : []),
      ...(run.result ? [{ kind: 'text' as const, text: run.result }] : []),
    ];
  }
  return [
    { kind: 'attempt', text: 'Try 1' },
    { kind: 'tool', title: 'Shell', text: 'pnpm outdated --format json' },
    { kind: 'tool', title: 'Shell', text: 'pnpm audit --json' },
    ...(run.result ? [{ kind: 'text' as const, text: run.result }] : []),
  ];
}

/**
 * The asks agents have put to Jules: Codex's questionnaire on partial refunds, and Claude's review of the checkout
 * variants (the section is in the sample design canvas). The Codex one has no call holding it any more: it reads
 * the answer when it asks AVA.
 */
export function sampleAsks(): Ask[] {
  const minute = 60_000;
  const now = Date.now();
  return [
    {
      id: 'ask-refunds',
      projectId: 'sample-checkout',
      folder: `${SESSIONS}/halden-store/partial-refunds`,
      branch: 'partial-refunds',
      agent: 'codex',
      taskId: 't3',
      at: now - 20 * minute,
      title: 'Partial refunds: three calls before I write the migration',
      context:
        'The refunds table needs a column for where the money goes and one for the shipping fee, and the notifications depend on both. Changing them after the migration ships means a backfill, so I would rather ask now.',
      body: {
        kind: 'questionnaire',
        questions: [
          {
            id: 'to',
            header: 'Refund to',
            text: 'Where does a partial refund go?',
            options: [
              {
                label: 'Original card',
                description: 'Stripe refunds the charge; 5–10 days for the customer',
                recommended: true,
              },
              { label: 'Store credit' },
              { label: 'Customer chooses at checkout' },
            ],
          },
          {
            id: 'shipping',
            header: 'Shipping',
            text: 'Refund the shipping fee on a partial refund?',
            options: [
              { label: 'Never' },
              { label: 'Only when every item comes back', recommended: true },
              { label: 'Pro rata' },
            ],
          },
          {
            id: 'notify',
            header: 'Notify',
            text: 'Who hears about a partial refund?',
            multiple: true,
            options: [
              { label: 'Customer, by email' },
              { label: 'Support, in Slack' },
              { label: 'Finance, in the weekly report' },
            ],
          },
        ],
      },
      status: 'open',
      returnedAt: now - 8 * minute,
    },
    {
      id: 'ask-checkout',
      projectId: 'sample-checkout',
      folder: `${SESSIONS}/halden-store/stripe-elements`,
      branch: 'stripe-elements',
      agent: 'claude',
      taskId: 't1',
      at: now - 5 * minute,
      title: 'Checkout: pick a variant',
      body: {
        kind: 'review',
        page: 'page-checkout',
        sections: ['sec-checkout-variants'],
        sectionNames: ['Checkout · 3 variants'],
        prompt:
          'Three checkouts around the Payment Element. A puts Apple Pay first, B splits it into steps, C shows the summary first. Star one, and comment on what to keep from the others.',
      },
      status: 'open',
    },
  ];
}

/**
 * What waits on Jules across Halden's projects, as the inbox derives it in the app: agents asking, a blocker, reviews,
 * a run that failed, mentions. The same story as the sample events and messages; the task keys and titles are filled
 * from the projects. The last one is snoozed until tomorrow morning.
 */
export function sampleInbox(): InboxItem[] {
  const minute = 60_000;
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const item = (
    id: string,
    kind: InboxItem['kind'],
    projectId: string,
    taskId: string | null,
    ago: number,
    summary: string,
    extra: Partial<InboxItem> = {},
  ): InboxItem => ({
    id,
    kind,
    projectId,
    at: Date.now() - ago,
    taskId,
    taskKey: null,
    taskTitle: null,
    who: null,
    summary,
    folder: null,
    url: null,
    messageId: null,
    account: null,
    snoozedUntil: null,
    ...extra,
  });
  const member = (name: string, memberId: string, botId: string) => ({
    name,
    memberId,
    botId,
    runtime: 'claude' as const,
  });
  const agent = (runtime: 'claude' | 'codex') => ({
    name: runtime === 'claude' ? 'Claude Code' : 'Codex',
    memberId: null,
    botId: null,
    runtime,
  });
  const person = (name: string) => ({ name, memberId: null, botId: null, runtime: null });
  const asks = sampleAsks();
  const asked = (ask: Ask) =>
    item(`ask:${ask.id}`, 'ask', ask.projectId, ask.taskId ?? null, Date.now() - ask.at, askSummary(ask), {
      who: agent(ask.agent === 'codex' ? 'codex' : 'claude'),
      folder: ask.folder,
      ask,
    });
  return [
    ...asks.map(asked),
    item(
      'question:qa-tax',
      'question',
      'sample-checkout',
      't6',
      minute,
      'Claude needs your permission to use Bash: pnpm playwright test tax',
      {
        who: member('QA Engineer', 'm-qa', 'bot-qa'),
        folder: `${SESSIONS}/halden-store/tax-per-country`,
      },
    ),
    item(
      'question:refunds-migrate',
      'question',
      'sample-checkout',
      't3',
      12 * minute,
      'Codex asks to run pnpm db:migrate on the staging database',
      {
        who: agent('codex'),
        folder: `${SESSIONS}/halden-store/partial-refunds`,
      },
    ),
    item(
      'message:msg4',
      'blocker',
      'sample-checkout',
      't3',
      25 * minute,
      'Partial refunds need the back office role refunds:write, which only you can grant in Stripe',
      {
        who: member('Payments Specialist', 'm-pay', 'bot-payments'),
        messageId: 'msg4',
      },
    ),
    item(
      'ci:https://github.com/halden/payments-api/pull/91:9c41e07d2a6f',
      'ciFailed',
      'sample-checkout',
      't3',
      18 * minute,
      'CI failed on #91: test',
      {
        who: agent('codex'),
        folder: `${SESSIONS}/halden-store/partial-refunds`,
        url: 'https://github.com/halden/payments-api/pull/91',
      },
    ),
    item(
      'limit:idempotency-keys',
      'limitHit',
      'sample-checkout',
      't2',
      36 * minute,
      'You’ve hit your limit · resets 6pm (Europe/Paris)',
      {
        who: agent('claude'),
        folder: `${SESSIONS}/halden-store/idempotency-keys`,
        account: 'claude-default',
      },
    ),
    item(
      'message:apple-pay-domain',
      'mention',
      'sample-checkout',
      't1b',
      38 * minute,
      'The Apple Pay domain file is on staging: can you register it in Stripe for production?',
      {
        who: member('Developer', 'm-dev', 'bot-dev'),
      },
    ),
    item(
      'stopped:sync-endpoint',
      'stopped',
      'sample-tidewater',
      'm-t1',
      52 * minute,
      'Failed before finishing (exit code 1)',
      {
        who: agent('codex'),
        folder: `${SESSIONS}/tidewater/offline-bookings`,
      },
    ),
    item('review:t2', 'review', 'sample-checkout', 't2', 2 * 60 * minute, 'Pull request #88 is ready for review', {
      who: member('Payments Specialist', 'm-pay', 'bot-payments'),
      url: 'https://github.com/halden/payments-api/pull/88',
    }),
    item(
      'mention:paypal',
      'mention',
      'sample-checkout',
      't9',
      3 * 60 * minute,
      '@jules the PayPal fallback needs your call before Friday: Germany only, or every country?',
      {
        who: person('mara-lindqvist'),
      },
    ),
    item(
      'review:m-t2',
      'review',
      'sample-tidewater',
      'm-t2',
      5 * 60 * minute,
      'Ready for review: the chart reads the tide API once a day',
      {
        who: agent('claude'),
      },
    ),
    item(
      'ci-infra:sample-relay:billing:1',
      'ciInfra',
      'sample-relay',
      null,
      95 * minute,
      'Billing or spending limit on #209, #212: The job was not started because recent account payments have failed or your spending limit needs to be increased.',
      {
        taskTitle: 'CI could not run on 2 pull requests',
        url: 'https://github.com/halden/relay/pull/212',
      },
    ),
    item('pr:r-t1', 'review', 'sample-relay', 'r-t1', 7 * 60 * minute, 'Opened pull request #214', {
      who: agent('codex'),
      url: 'https://github.com/halden/relay/pull/214',
      snoozedUntil: tomorrow.getTime(),
    }),
  ];
}

/** The failing step's end, as `gh run view --log-failed` gives it once trimmed: a refund capped at the wrong amount. */
export const SAMPLE_CI_LOG = ` RUN  v4.0.8 /home/runner/work/payments-api/payments-api

 ✓ src/intents/idempotency.test.ts (14 tests) 212ms
 ✓ src/webhooks/stripe.test.ts (22 tests) 388ms
 ❯ src/refunds/refund.test.ts (9 tests | 1 failed) 145ms
   ✓ partial refunds > refunds part of a captured payment
   × partial refunds > caps the amount at what is left to refund
   ✓ partial refunds > sends the idempotency key to Stripe

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/refunds/refund.test.ts > partial refunds > caps the amount at what is left to refund
AssertionError: expected 4200 to be 3500 // Object.is equality

- Expected
+ Received

- 3500
+ 4200

 ❯ src/refunds/refund.test.ts:48:31
     46|     await refund(order, { amount: 1500 });
     47|     const second = await refund(order, { amount: 5000 });
     48|     expect(second.amount).toBe(3500);
       |                           ^
     49|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯

 Test Files  1 failed | 23 passed (24)
      Tests  1 failed | 186 passed (187)
   Duration  4.12s
 ELIFECYCLE  Test failed. See above for more details.
Error: Process completed with exit code 1.`;

/**
 * The pull requests the CI loop watches in the demo: Stripe Elements' checks still running, idempotency keys' passing
 * in review (ready to merge), partial refunds' failing on a test, and the email worker's GitLab merge request, its
 * pipeline green but for a manual deploy.
 */
export function samplePulls(): PullCi[] {
  const minute = 60_000;
  const at = (ago: number) => new Date(Date.now() - ago).toISOString();
  const job = (repo: string, run: number, id: number) =>
    `https://github.com/halden/${repo}/actions/runs/${run}/job/${id}`;
  const check = (
    name: string,
    state: CiCheck['state'],
    url: string | null,
    workflow: string | null = 'CI',
    ago = 20 * minute,
  ): CiCheck => ({
    name,
    workflow,
    state,
    conclusion: { passing: 'success', failing: 'failure', skipped: 'skipped', pending: null, none: null }[state],
    url,
    startedAt: at(ago),
    completedAt: state === 'pending' ? null : at(ago - 4 * minute),
  });
  const pull = (fields: Partial<PullCi> & Pick<PullCi, 'url' | 'number' | 'taskId' | 'title' | 'branch'>): PullCi => ({
    projectId: 'sample-checkout',
    headSha: '',
    pullState: 'open',
    state: 'none',
    checks: [],
    changedAt: Date.now() - 20 * minute,
    failedAt: null,
    fixes: [],
    ...fields,
  });
  return [
    pull({
      url: 'https://github.com/halden/store-web/pull/231',
      number: 231,
      taskId: 't1',
      title: 'Stripe Elements in the checkout form',
      branch: 'stripe-elements',
      headSha: '2be81f4c90d1',
      state: 'pending',
      checks: [
        check('typecheck', 'passing', job('store-web', 8812, 3301), 'CI', 6 * minute),
        check('lint', 'passing', job('store-web', 8812, 3302), 'CI', 6 * minute),
        check('test', 'pending', job('store-web', 8812, 3303), 'CI', 5 * minute),
        check('e2e (webkit)', 'pending', job('store-web', 8812, 3304), 'CI', 5 * minute),
        check('Vercel', 'pending', 'https://vercel.com/halden/store-web', null, 5 * minute),
      ],
      changedAt: Date.now() - 5 * minute,
    }),
    pull({
      url: 'https://github.com/halden/payments-api/pull/88',
      number: 88,
      taskId: 't2',
      title: 'Idempotency keys on payment intents',
      branch: 'idempotency-keys',
      headSha: 'a71d03e5bb20',
      state: 'passing',
      checks: [
        check('typecheck', 'passing', job('payments-api', 5120, 1401), 'CI', 3 * 60 * minute),
        check('lint', 'passing', job('payments-api', 5120, 1402), 'CI', 3 * 60 * minute),
        check('test', 'passing', job('payments-api', 5120, 1403), 'CI', 3 * 60 * minute),
        check('migrations', 'skipped', job('payments-api', 5120, 1404), 'CI', 3 * 60 * minute),
      ],
      changedAt: Date.now() - 170 * minute,
    }),
    pull({
      url: 'https://github.com/halden/payments-api/pull/91',
      number: 91,
      taskId: 't3',
      title: 'Partial refunds from the back office',
      branch: 'partial-refunds',
      headSha: '9c41e07d2a6f',
      state: 'failing',
      checks: [
        check('typecheck', 'passing', job('payments-api', 5188, 1520), 'CI', 22 * minute),
        check('lint', 'passing', job('payments-api', 5188, 1521), 'CI', 22 * minute),
        check('test', 'failing', job('payments-api', 5188, 1522), 'CI', 22 * minute),
      ],
      changedAt: Date.now() - 18 * minute,
      failedAt: Date.now() - 18 * minute,
    }),
    pull({
      url: 'https://gitlab.com/halden/store/email-worker/-/merge_requests/17',
      number: 17,
      taskId: 't4',
      title: 'Receipts in the shopper’s language',
      branch: 'receipt-locale',
      headSha: 'e04b7a19c3d2',
      state: 'passing',
      checks: [
        check('build', 'passing', 'https://gitlab.com/halden/store/email-worker/-/jobs/40211', 'build', 50 * minute),
        check('go test', 'passing', 'https://gitlab.com/halden/store/email-worker/-/jobs/40212', 'test', 46 * minute),
        check('mjml lint', 'passing', 'https://gitlab.com/halden/store/email-worker/-/jobs/40213', 'test', 46 * minute),
        check('deploy:staging', 'skipped', 'https://gitlab.com/halden/store/email-worker/-/jobs/40214', 'deploy'),
      ],
      changedAt: Date.now() - 40 * minute,
    }),
  ];
}

/**
 * The demo's pull requests as AVA's header shows them (pulls.rs): store-web merges through a merge queue, and #91 is
 * the signed-in account's own, so its review buttons say why they wait.
 */
export function samplePullView(url: string): PullView | null {
  const mr = sampleMergeRequestView(url);
  if (mr) return mr;
  const found = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/.exec(url);
  if (!found) return null;
  const [, owner = '', repo = '', number = '0'] = found;
  const canonical = `https://github.com/${owner}/${repo}/pull/${number}`;
  const day = 86_400_000;
  const known: Record<string, Partial<PullView> & Pick<PullView, 'title' | 'author' | 'head'>> = {
    'https://github.com/halden/store-web/pull/231': {
      title: 'Stripe Elements in the checkout form',
      author: 'mara-lindqvist',
      head: 'stripe-elements',
      body: 'Moves the checkout to the **Payment Element**: cards, Apple Pay and Link in one field.\n\n- Card input replaced\n- Apple Pay behind a flag\n- Tests for declined cards',
      additions: 412,
      deletions: 187,
      changedFiles: 14,
      reviews: [
        { author: 'tomasz-k', state: 'COMMENTED', submittedAt: new Date(Date.now() - 3 * 3_600_000).toISOString() },
      ],
      requested: ['jules-moreau'],
    },
    'https://github.com/halden/payments-api/pull/88': {
      title: 'Idempotency keys on payment intents',
      author: 'tomasz-k',
      head: 'idempotency-keys',
      body: 'Every `POST /intents` takes an `Idempotency-Key`; a retry returns the first answer.',
      additions: 96,
      deletions: 12,
      changedFiles: 5,
      reviewDecision: 'APPROVED',
      mergeState: 'CLEAN',
      reviews: [{ author: 'mara-lindqvist', state: 'APPROVED', submittedAt: new Date(Date.now() - day).toISOString() }],
    },
    'https://github.com/halden/payments-api/pull/91': {
      title: 'Partial refunds from the back office',
      author: 'jules-moreau',
      head: 'partial-refunds',
      body: 'Refund part of an order: the amount is capped at what was paid.',
      additions: 230,
      deletions: 41,
      changedFiles: 9,
      requested: ['tomasz-k'],
    },
  };
  const fields = known[canonical];
  return {
    provider: 'github',
    url: canonical,
    owner,
    repo,
    number: Number(number),
    body: '',
    state: 'open',
    draft: false,
    authorAvatar: null,
    createdAt: new Date(Date.now() - 2 * day).toISOString(),
    base: 'main',
    additions: 18,
    deletions: 4,
    changedFiles: 2,
    reviewDecision: 'REVIEW_REQUIRED',
    mergeable: 'MERGEABLE',
    mergeState: 'BLOCKED',
    inMergeQueue: false,
    mergeQueue: repo === 'store-web',
    mergeTrain: false,
    mergeMethods: ['squash', 'merge'],
    viewer: 'jules-moreau',
    reviews: [],
    requested: [],
    autoMerge: false,
    autoMergeAllowed: repo === 'payments-api',
    deleteBranchDefault: true,
    headExists: true,
    ...(fields ?? { title: `Pull request #${number}`, author: 'mara-lindqvist', head: `feature-${number}` }),
    mine: fields?.author === 'jules-moreau',
  };
}

/**
 * A GitLab merge request of the demo (gitlab_mr.rs): the email worker's, approved once of the two its project asks
 * for; any other one on GitLab reads as a plain open merge request.
 */
function sampleMergeRequestView(url: string): PullView | null {
  const found = /^https:\/\/([\w.-]+)\/((?:[\w.-]+\/)+[\w.-]+)\/-\/merge_requests\/(\d+)/.exec(url);
  if (!found) return null;
  const [, host = '', path = '', number = '0'] = found;
  const canonical = `https://${host}/${path}/-/merge_requests/${number}`;
  const parts = path.split('/');
  const repo = parts.pop() ?? '';
  const hour = 3_600_000;
  const known = canonical === 'https://gitlab.com/halden/store/email-worker/-/merge_requests/17';
  return {
    provider: 'gitlab',
    url: canonical,
    owner: parts.join('/'),
    repo,
    number: Number(number),
    title: known ? 'Receipts in the shopper’s language' : `Merge request !${number}`,
    body: known
      ? 'Receipt emails follow the **order’s locale**, not the store’s default.\n\n- MJML templates per locale (en, de, fr, sv)\n- Falls back to English when a string is missing\n- Snapshot tests for each locale'
      : '',
    state: 'open',
    draft: false,
    author: known ? 'kai-oduya' : 'mara-lindqvist',
    authorAvatar: null,
    createdAt: new Date(Date.now() - 20 * hour).toISOString(),
    head: known ? 'receipt-locale' : `feature-${number}`,
    base: 'main',
    additions: known ? 184 : 12,
    deletions: known ? 37 : 3,
    changedFiles: known ? 11 : 2,
    reviewDecision: 'REVIEW_REQUIRED',
    mergeable: 'MERGEABLE',
    mergeState: 'BLOCKED',
    inMergeQueue: false,
    mergeQueue: false,
    mergeTrain: false,
    mergeMethods: ['squash', 'merge'],
    viewer: 'jules-moreau',
    mine: false,
    reviews: known
      ? [{ author: 'tomasz-k', state: 'APPROVED', submittedAt: new Date(Date.now() - 2 * hour).toISOString() }]
      : [],
    requested: known ? ['jules-moreau'] : [],
    autoMerge: false,
    autoMergeAllowed: false,
    deleteBranchDefault: true,
    headExists: true,
  };
}

/** A demo file of a pull request: its text before and after (`null` where it is not there). */
type SampleFile = { path: string; previousPath?: string; before: string | null; after: string | null };

const PAYMENT_FORM_BEFORE = `import { useState } from 'react';

import { CardInput } from './CardInput';
import { createIntent } from '../api/intents';

export function PaymentForm({ cart }: { cart: Cart }) {
  const [card, setCard] = useState<CardDetails | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function pay() {
    if (!card) return;
    const intent = await createIntent(cart.totalCents);
    const result = await intent.confirm(card);
    if (result.error) setError(result.error.message);
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); void pay(); }}>
      <CardInput onChange={setCard} />
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={!card}>Pay {formatCents(cart.totalCents)}</button>
    </form>
  );
}
`;

const PAYMENT_FORM_AFTER = `import { PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { useState } from 'react';

import { useDeclined } from './useDeclined';

export function PaymentForm({ cart }: { cart: Cart }) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const declined = useDeclined();

  async function pay() {
    if (!stripe || !elements) return;
    setBusy(true);
    const { error } = await stripe.confirmPayment({
      elements,
      confirmParams: { return_url: \`\${location.origin}/order/done\` },
    });
    if (error) declined.show(error);
    setBusy(false);
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); void pay(); }}>
      <PaymentElement options={{ layout: 'tabs', wallets: { applePay: flags.applePay ? 'auto' : 'never' } }} />
      {declined.message && <p role="alert">{declined.message}</p>}
      <button type="submit" disabled={!stripe || busy}>Pay {formatCents(cart.totalCents)}</button>
    </form>
  );
}
`;

const RENDER_BEFORE = `package receipt

import (
\t"bytes"
\t"fmt"

\t"github.com/halden/email-worker/internal/mjml"
)

// Render writes an order's receipt in the store's language.
func Render(order Order, store Store) ([]byte, error) {
\ttemplate, err := mjml.Load("receipt." + store.Locale + ".mjml")
\tif err != nil {
\t\treturn nil, fmt.Errorf("receipt template: %w", err)
\t}
\tvar out bytes.Buffer
\terr = template.Execute(&out, order)
\treturn out.Bytes(), err
}
`;

const RENDER_AFTER = `package receipt

import (
\t"bytes"
\t"errors"
\t"fmt"
\t"io/fs"

\t"github.com/halden/email-worker/internal/mjml"
)

// Render writes an order's receipt in the shopper's language, English when there is no template for it.
func Render(order Order, store Store) ([]byte, error) {
\tlocale := order.Locale
\tif locale == "" {
\t\tlocale = store.Locale
\t}
\ttemplate, err := mjml.Load("receipt." + locale + ".mjml")
\tif errors.Is(err, fs.ErrNotExist) {
\t\ttemplate, err = mjml.Load("receipt.en.mjml")
\t}
\tif err != nil {
\t\treturn nil, fmt.Errorf("receipt template: %w", err)
\t}
\tvar out bytes.Buffer
\terr = template.Execute(&out, order)
\treturn out.Bytes(), err
}
`;

const SAMPLE_FILES: Record<string, SampleFile[]> = {
  'https://github.com/halden/store-web/pull/231': [
    { path: 'src/checkout/PaymentForm.tsx', before: PAYMENT_FORM_BEFORE, after: PAYMENT_FORM_AFTER },
    {
      path: 'src/checkout/useDeclined.ts',
      before: null,
      after: `import type { StripeError } from '@stripe/stripe-js';
import { useState } from 'react';

const WORDS: Record<string, string> = {
  card_declined: 'Your bank declined the card. Try another one.',
  insufficient_funds: 'The card has not enough funds.',
  expired_card: 'The card has expired.',
};

/** A declined payment's message, in words a shopper understands. */
export function useDeclined() {
  const [message, setMessage] = useState<string | null>(null);
  return {
    message,
    show: (error: StripeError) => setMessage(WORDS[error.decline_code ?? error.code ?? ''] ?? error.message ?? null),
  };
}
`,
    },
    {
      path: 'src/checkout/CardInput.tsx',
      before: `import { CardElement } from '@stripe/react-stripe-js';

export function CardInput({ onChange }: { onChange: (card: CardDetails | null) => void }) {
  return <CardElement onChange={(e) => onChange(e.complete ? e : null)} />;
}
`,
      after: null,
    },
  ],
  'https://gitlab.com/halden/store/email-worker/-/merge_requests/17': [
    { path: 'internal/receipt/render.go', before: RENDER_BEFORE, after: RENDER_AFTER },
    {
      path: 'templates/receipt.de.mjml',
      before: null,
      after: `<mjml>
  <mj-body>
    <mj-section>
      <mj-column>
        <mj-text font-size="20px">Danke für deine Bestellung, {{ .Customer.FirstName }}!</mj-text>
        <mj-text>Bestellnummer {{ .Number }} · {{ .Total | money }}</mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>
`,
    },
    {
      path: 'internal/receipt/render_test.go',
      before: `package receipt

import "testing"

func TestRender(t *testing.T) {
\tif _, err := Render(sampleOrder(), Store{Locale: "en"}); err != nil {
\t\tt.Fatal(err)
\t}
}
`,
      after: `package receipt

import "testing"

func TestRender(t *testing.T) {
\tfor _, locale := range []string{"en", "de", "fr", "sv", "pt"} {
\t\torder := sampleOrder()
\t\torder.Locale = locale
\t\tif _, err := Render(order, Store{Locale: "en"}); err != nil {
\t\t\tt.Fatalf("%s: %v", locale, err)
\t\t}
\t}
}
`,
    },
  ],
};

/** The demo's files of a pull request, or one plain file for a pull request the demo does not know. */
function sampleFilesOf(pull: PullView): SampleFile[] {
  return (
    SAMPLE_FILES[pull.url] ?? [
      {
        path: `src/${pull.head}.ts`,
        before: `export const enabled = false;\n`,
        after: `// ${pull.title}\nexport const enabled = true;\n`,
      },
    ]
  );
}

/** Lines added and removed between two texts, and the one hunk the demo gives each file. */
function sampleDiff(before: string | null, after: string | null) {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  const old = new Set(a);
  const now = new Set(b);
  const additions = b.filter((l) => !old.has(l)).length;
  const deletions = a.filter((l) => !now.has(l)).length;
  return { additions, deletions, hunks: [{ oldStart: 1, oldLines: a.length, newStart: 1, newLines: b.length }] };
}

function sampleStatus(f: SampleFile): PullFile['status'] {
  if (f.before === null) return 'added';
  if (f.after === null) return 'removed';
  return f.previousPath ? 'renamed' : 'modified';
}

export function samplePullFiles(pull: PullView): PullFile[] {
  return sampleFilesOf(pull).map((f) => ({
    path: f.path,
    previousPath: f.previousPath ?? null,
    status: sampleStatus(f),
    noDiff: false,
    ...sampleDiff(f.before, f.after),
  }));
}

export function samplePullFileTexts(pull: PullView, path: string): { before: string | null; after: string | null } {
  const file = sampleFilesOf(pull).find((f) => f.path === path);
  return { before: file?.before ?? null, after: file?.after ?? null };
}

export function samplePullCommits(pull: PullView): PullCommit[] {
  const hour = 3_600_000;
  const titles: Record<string, string[]> = {
    'https://github.com/halden/store-web/pull/231': [
      'Payment Element in place of the card input',
      'Declined cards say why, in words',
      'Apple Pay behind the applePay flag',
    ],
    'https://gitlab.com/halden/store/email-worker/-/merge_requests/17': [
      'Receipts follow the order’s locale',
      'German receipt template',
      'Fall back to English when a template is missing',
    ],
  };
  const list = titles[pull.url] ?? [pull.title];
  return list.map((title, i) => {
    const sha = `${(0x2be81f4 + i * 0x1f3a7 + pull.number).toString(16)}c90d1a7e3`.slice(0, 12).padEnd(40, '0');
    return {
      sha,
      title,
      author: pull.author,
      avatar: null,
      at: new Date(Date.now() - (list.length - i) * 5 * hour).toISOString(),
      url:
        pull.provider === 'gitlab'
          ? `${pull.url.replace(/\/-\/merge_requests\/.*/, '')}/-/commit/${sha}`
          : `https://github.com/${pull.owner}/${pull.repo}/commit/${sha}`,
    };
  });
}

/** The demo's threads and comments: a question on a line, a resolved one, a word on the whole. */
export function samplePullDiscussion(pull: PullView): PullDiscussion {
  const hour = 3_600_000;
  const at = (ago: number) => new Date(Date.now() - ago * hour).toISOString();
  const comment = (id: string, author: string, body: string, ago: number) => ({
    id,
    author,
    avatar: null,
    body,
    createdAt: at(ago),
    mine: author === pull.viewer,
    review: null,
  });
  if (pull.url === 'https://github.com/halden/store-web/pull/231') {
    return {
      threads: [
        {
          id: 'PRRT_store-web-231-1',
          path: 'src/checkout/PaymentForm.tsx',
          line: 17,
          oldLine: null,
          resolved: false,
          resolvable: true,
          outdated: false,
          comments: [
            comment(
              'c1',
              'tomasz-k',
              'Should `return_url` carry the order id? The done page reads it to show the receipt.',
              3,
            ),
          ],
        },
        {
          id: 'PRRT_store-web-231-2',
          path: 'src/checkout/useDeclined.ts',
          line: 6,
          oldLine: null,
          resolved: true,
          resolvable: true,
          outdated: false,
          comments: [
            comment('c2', 'tomasz-k', 'Is `insufficient_funds` worth telling apart?', 4),
            comment('c3', 'mara-lindqvist', 'Support asked for it: shoppers retry the same card otherwise.', 3.5),
          ],
        },
      ],
      comments: [
        {
          ...comment('c4', 'tomasz-k', 'Works in Safari with Apple Pay on. Two notes on the form.', 3),
          review: 'COMMENTED',
        },
      ],
    };
  }
  if (pull.url === 'https://gitlab.com/halden/store/email-worker/-/merge_requests/17') {
    return {
      threads: [
        {
          id: 'a91c3e0f5b7d2e4c6a8b0d1f3e5a7c9b1d3f5e7a',
          path: 'internal/receipt/render.go',
          line: 19,
          oldLine: null,
          resolved: false,
          resolvable: true,
          outdated: false,
          comments: [
            comment('n1', 'tomasz-k', 'Log the fallback? We would like to know which locales miss a template.', 2),
          ],
        },
        {
          id: 'b02d4f1a6c8e3f5d7b9c1e2a4f6b8d0c2e4a6f8b',
          path: null,
          line: null,
          oldLine: null,
          resolved: false,
          resolvable: true,
          outdated: false,
          comments: [comment('n2', 'kai-oduya', 'French and Swedish templates come in a follow-up.', 5)],
        },
      ],
      comments: [comment('n3', 'tomasz-k', 'Approved: the snapshots read well.', 2)],
    };
  }
  return { threads: [], comments: [] };
}
