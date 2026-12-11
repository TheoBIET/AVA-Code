/*
 * Halden Store on Railway, for `pnpm dev:web`: production, staging and a pull request's environment. The web app reads
 * the payments API, both read Postgres (with its volume) and Redis, and the email worker reads Redis. In production
 * the payments API's last build failed on a Stripe type change; staging's web app is deploying.
 */
import type {
  RailwayCanvas,
  RailwayDeployment,
  RailwayDeploymentPage,
  RailwayLogKind,
  RailwayLogLine,
  RailwayNode,
  RailwayOverview,
  RailwayServiceMetrics,
} from './api';

const minute = 60_000;
const hour = 60 * minute;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

type Env = 'production' | 'staging' | 'pr-231';
const ENVS: { id: string; name: string; env: Env }[] = [
  { id: 'rw-env-production', name: 'production', env: 'production' },
  { id: 'rw-env-staging', name: 'staging', env: 'staging' },
  { id: 'rw-env-pr-231', name: 'halden-store-pr-231', env: 'pr-231' },
];
const envOf = (id: string): Env => ENVS.find((e) => e.id === id)?.env ?? 'production';

type Spec = Pick<RailwayNode, 'id' | 'kind' | 'name' | 'engine' | 'image' | 'repo' | 'layer' | 'row'> & {
  variables: string[];
};

const SERVICES: Spec[] = [
  {
    id: 'rw-web',
    kind: 'service',
    name: 'web',
    engine: null,
    image: null,
    repo: 'halden/store-web',
    variables: ['NEXT_PUBLIC_STRIPE_KEY', 'PAYMENTS_API_URL', 'SENTRY_DSN', 'SESSION_SECRET'],
    layer: 0,
    row: 0,
  },
  {
    id: 'rw-worker',
    kind: 'service',
    name: 'email-worker',
    engine: null,
    image: 'registry.gitlab.com/halden/store/email-worker:1.8.2',
    repo: null,
    variables: ['POSTMARK_TOKEN', 'QUEUE_URL', 'SENTRY_DSN'],
    layer: 0,
    row: 1,
  },
  {
    id: 'rw-api',
    kind: 'service',
    name: 'payments-api',
    engine: null,
    image: null,
    repo: 'halden/payments-api',
    variables: ['DATABASE_URL', 'REDIS_URL', 'SENTRY_DSN', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
    layer: 1,
    row: 0,
  },
  {
    id: 'rw-postgres',
    kind: 'database',
    name: 'Postgres',
    engine: 'postgres',
    image: 'ghcr.io/railwayapp-templates/postgres-ssl:17',
    repo: null,
    variables: ['DATABASE_PUBLIC_URL', 'DATABASE_URL', 'PGDATABASE', 'PGHOST', 'PGPASSWORD', 'PGUSER'],
    layer: 2,
    row: 0,
  },
  {
    id: 'rw-redis',
    kind: 'database',
    name: 'Redis',
    engine: 'redis',
    image: 'redis:8.2',
    repo: null,
    variables: ['REDISHOST', 'REDISPASSWORD', 'REDIS_URL'],
    layer: 2,
    row: 2,
  },
];

/** The latest deployment of each service, per environment: status and age. */
const LATEST: Record<Env, Record<string, { status: string; age: number }>> = {
  production: {
    'rw-web': { status: 'SUCCESS', age: 5 * hour },
    'rw-worker': { status: 'SUCCESS', age: 2 * 24 * hour },
    'rw-api': { status: 'FAILED', age: 38 * minute },
    'rw-postgres': { status: 'SUCCESS', age: 41 * 24 * hour },
    'rw-redis': { status: 'SUCCESS', age: 41 * 24 * hour },
  },
  staging: {
    'rw-web': { status: 'DEPLOYING', age: 2 * minute },
    'rw-worker': { status: 'SUCCESS', age: 2 * 24 * hour },
    'rw-api': { status: 'SUCCESS', age: 3 * hour },
    'rw-postgres': { status: 'SUCCESS', age: 41 * 24 * hour },
    'rw-redis': { status: 'SUCCESS', age: 41 * 24 * hour },
  },
  'pr-231': {
    'rw-web': { status: 'SUCCESS', age: 50 * minute },
    'rw-api': { status: 'SUCCESS', age: 50 * minute },
    'rw-postgres': { status: 'SUCCESS', age: 50 * minute },
  },
};

const DOMAINS: Record<Env, Record<string, string[]>> = {
  production: {
    'rw-web': ['store.halden.dev', 'web-production-3f1a.up.railway.app'],
    'rw-api': ['payments-api-production.up.railway.app'],
  },
  staging: {
    'rw-web': ['web-staging-77c2.up.railway.app'],
    'rw-api': ['payments-api-staging.up.railway.app'],
  },
  'pr-231': { 'rw-web': ['web-halden-store-pr-231.up.railway.app'] },
};

const EDGES = [
  { from: 'rw-web', to: 'rw-api', variables: ['PAYMENTS_API_URL'] },
  { from: 'rw-api', to: 'rw-postgres', variables: ['DATABASE_URL'] },
  { from: 'rw-api', to: 'rw-redis', variables: ['REDIS_URL'] },
  { from: 'rw-worker', to: 'rw-redis', variables: ['QUEUE_URL'] },
];

const BRANCHES: Record<Env, string> = { production: 'main', staging: 'main', 'pr-231': 'checkout-one-page' };

const latestId = (env: Env, service: string) => `rw-dep-${env}-${service}-0`;

export function sampleRailway(): RailwayOverview {
  return {
    name: 'halden-store',
    environments: ENVS.map(({ id, name, env }) => ({
      id,
      name,
      services: SERVICES.filter((s) => LATEST[env][s.id]).map((s) => {
        const latest = LATEST[env][s.id];
        const domain = DOMAINS[env][s.id]?.[0];
        return {
          id: s.id,
          name: s.name,
          status: latest?.status ?? null,
          url: domain ? `https://${domain}` : null,
          deployedAt: latest ? ago(latest.age) : null,
          deploymentId: latestId(env, s.id),
        };
      }),
    })),
  };
}

export function sampleRailwayCanvas(environmentId: string): RailwayCanvas {
  const env = envOf(environmentId);
  const here = SERVICES.filter((s) => LATEST[env][s.id]);
  const nodes: RailwayNode[] = here.map((s) => {
    const latest = LATEST[env][s.id];
    return {
      ...s,
      // A pull request's environment has no Redis: Postgres is alone in the last column.
      row: env === 'pr-231' && s.id === 'rw-postgres' ? 0 : s.row,
      status: latest?.status ?? null,
      deploymentId: latestId(env, s.id),
      deployedAt: latest ? ago(latest.age) : null,
      domains: DOMAINS[env][s.id] ?? [],
      serviceId: null,
      volume: null,
    };
  });
  nodes.push({
    id: `rw-vol-${env}`,
    kind: 'volume',
    name: 'postgres-volume',
    engine: null,
    image: null,
    repo: null,
    status: null,
    deploymentId: null,
    deployedAt: null,
    domains: [],
    variables: [],
    serviceId: 'rw-postgres',
    volume: {
      mountPath: '/var/lib/postgresql/data',
      sizeMb: env === 'production' ? 50_000 : 5_000,
      usedMb: { production: 8_412, staging: 1_204, 'pr-231': 96 }[env],
      state: 'READY',
    },
    layer: 2,
    row: 1,
  });
  const ids = new Set(nodes.map((n) => n.id));
  return {
    nodes,
    edges: [
      ...EDGES.filter((e) => ids.has(e.from) && ids.has(e.to)),
      { from: 'rw-postgres', to: `rw-vol-${env}`, variables: [] },
    ],
  };
}

/** The commits each repository deployed, newest first. */
const COMMITS: Record<string, [string, string, string][]> = {
  'rw-web': [
    ['b81c0e4', 'One-page checkout: keep the basket open on mobile', 'mara-lind'],
    ['4f02a9d', 'Gift card field behind the flag', 'ines-k'],
    ['e19d7b2', 'Product page: lazy images under the fold', 'mara-lind'],
    ['77a3c51', 'Bump Next to 16.1', 'tomasz-w'],
    ['0c5e918', 'Fix the size guide modal on Safari', 'mara-lind'],
    ['a4410fe', 'Checkout copy from the review', 'ines-k'],
    ['39bd2c7', 'Basket: show the delivery date', 'mara-lind'],
    ['d2e6f10', 'Sentry release tags', 'tomasz-w'],
  ],
  'rw-api': [
    ['c3f9a12', 'Refunds read the charge from the Payment Intent', 'tomasz-w'],
    ['91be4d0', 'Payment Intents in place of Charges', 'tomasz-w'],
    ['5a7720c', 'Idempotency keys on capture', 'tomasz-w'],
    ['e0d81b3', 'Webhooks: retry on 409 from Postgres', 'jules'],
    ['2b6f4ae', 'Bump stripe to 20.0.0', 'renovate[bot]'],
    ['8c90de1', 'Health check reads Redis too', 'jules'],
    ['f4a1170', 'Log the order id with every request', 'tomasz-w'],
    ['17e2c9b', 'Drop the v1 checkout endpoint', 'tomasz-w'],
  ],
  'rw-worker': [
    ['1.8.2', 'email-worker 1.8.2', 'jules'],
    ['1.8.1', 'email-worker 1.8.1', 'jules'],
    ['1.8.0', 'email-worker 1.8.0', 'jules'],
    ['1.7.4', 'email-worker 1.7.4', 'jules'],
  ],
};

export function sampleRailwayDeployments(environmentId: string, serviceId: string): RailwayDeploymentPage {
  const env = envOf(environmentId);
  const latest = LATEST[env][serviceId];
  if (!latest) return { deployments: [], next: null };
  const commits = COMMITS[serviceId];
  if (!commits) {
    // A database: deployed once from its image, when the project was made.
    return {
      deployments: [
        deployment(env, serviceId, 0, latest.status, latest.age, 95_000, null, 'deploy', { canRollback: false }),
      ],
      next: null,
    };
  }
  let age = latest.age;
  const deployments = commits.map((commit, i) => {
    // Before a failed or running one, the one before still runs.
    let status = i === 1 && latest.status !== 'SUCCESS' ? 'SUCCESS' : 'REMOVED';
    if (i === 0) status = latest.status;
    const shown = deployment(env, serviceId, i, status, age, 70_000 + ((i * 37_000) % 90_000), commit, 'deploy', {
      // The worker's 1.7.4 crashed on start: a bad Postmark token, fixed by 1.8.0.
      status: serviceId === 'rw-worker' && i === 3 ? 'CRASHED' : status,
    });
    age += (i % 2 ? 26 : 7) * hour;
    return shown;
  });
  return { deployments, next: null };
}

function deployment(
  env: Env,
  serviceId: string,
  index: number,
  status: string,
  age: number,
  took: number,
  commit: [string, string, string] | null,
  reason: string,
  override: { status?: string; canRollback?: boolean } = {},
): RailwayDeployment {
  const shown = override.status ?? status;
  const running = shown === 'BUILDING' || shown === 'DEPLOYING';
  const finished = shown === 'SUCCESS' || shown === 'FAILED';
  return {
    id: `rw-dep-${env}-${serviceId}-${index}`,
    status: shown,
    createdAt: ago(age),
    finishedAt: finished ? ago(age - (shown === 'FAILED' ? 52_000 : took)) : null,
    commitHash:
      commit && !commit[0].includes('.') ? `${commit[0]}4c1e9f0a2b7d3e58a6f1c0b9d2e4a7f3c18`.slice(0, 40) : null,
    commitMessage: commit?.[1] ?? null,
    author: commit?.[2] ?? 'jules',
    branch: commit && !commit[0].includes('.') ? BRANCHES[env] : null,
    reason,
    canRedeploy: !running,
    canRollback: override.canRollback ?? (shown === 'REMOVED' || shown === 'SUCCESS'),
  };
}

const line = (at: number, message: string, severity: RailwayLogLine['severity'] = 'info'): RailwayLogLine => ({
  timestamp: new Date(at).toISOString(),
  message,
  severity,
});

/** The payments API's failed build: Stripe 20 dropped `charges` from Payment Intents. */
function failedBuild(start: number): RailwayLogLine[] {
  const t = (s: number) => start + s * 1000;
  const lines: [number, string, RailwayLogLine['severity']?][] = [
    [0, 'scheduling build on Metal builder "builder-mzq4kp"'],
    [1, 'fetched snapshot sha256:8f13c2… (412 kB)'],
    [1, 'unpacking archive'],
    [2, 'using build driver railpack-v0.15.1'],
    [2, '↳ Detected Node'],
    [2, '↳ Using pnpm package manager'],
    [2, '↳ Found build script: tsc -p tsconfig.build.json'],
    [3, 'Packages: node 22.21.1, pnpm 10.24.0'],
    [3, 'Steps: install → build'],
    [4, 'load build definition from ./railpack-plan.json'],
    [5, '[install] pnpm install --frozen-lockfile'],
    [9, 'Lockfile is up to date, resolution step is skipped'],
    [12, 'Packages: +418'],
    [19, 'Progress: resolved 418, reused 402, downloaded 16, added 418, done'],
    [20, 'dependencies:'],
    [20, '+ fastify 5.6.2'],
    [20, '+ ioredis 5.8.2'],
    [20, '+ pg 8.16.3'],
    [20, '+ stripe 20.0.0'],
    [20, '+ zod 4.1.12'],
    [21, 'devDependencies:'],
    [21, '+ typescript 5.9.3'],
    [21, '+ vitest 4.0.8'],
    [22, 'Done in 13.4s using pnpm v10.24.0'],
    [23, '[build] pnpm run build'],
    [24, '> payments-api@2.5.1 build /app'],
    [24, '> tsc -p tsconfig.build.json'],
    [
      38,
      "src/refunds/create.ts(41,37): error TS2339: Property 'charges' does not exist on type 'PaymentIntent'.",
      'error',
    ],
    [38, "src/refunds/create.ts(42,22): error TS7006: Parameter 'charge' implicitly has an 'any' type.", 'error'],
    [
      38,
      "src/webhooks/payment-intent.ts(67,30): error TS2339: Property 'charges' does not exist on type 'PaymentIntent'.",
      'error',
    ],
    [39, 'Found 3 errors in 2 files.', 'error'],
    [39, ''],
    [39, 'Errors  Files'],
    [39, '     2  src/refunds/create.ts:41'],
    [39, '     1  src/webhooks/payment-intent.ts:67'],
    [39, ' ELIFECYCLE  Command failed with exit code 2.', 'error'],
    [40, 'process "pnpm run build" did not complete successfully: exit code: 2', 'error'],
    [
      40,
      'Build Failed: build daemon returned an error < failed to solve: process "pnpm run build" did not complete successfully: exit code: 2 >',
      'error',
    ],
  ];
  return lines.map(([s, message, severity]) => line(t(s), message, severity));
}

function goodBuild(start: number, service: string): RailwayLogLine[] {
  const t = (s: number) => start + s * 1000;
  const web = service === 'rw-web';
  const lines: [number, string, RailwayLogLine['severity']?][] = [
    [0, 'scheduling build on Metal builder "builder-k2c9wd"'],
    [1, 'unpacking archive'],
    [2, 'using build driver railpack-v0.15.1'],
    [2, '↳ Detected Node'],
    [2, '↳ Using pnpm package manager'],
    [3, '[install] pnpm install --frozen-lockfile'],
    [14, `Packages: +${web ? 612 : 418}`],
    [18, 'Done in 15.1s using pnpm v10.24.0'],
    [19, '[build] pnpm run build'],
    ...(web
      ? ([
          [20, '▲ Next.js 16.1.0'],
          [21, 'Creating an optimized production build ...'],
          [44, '⚠ Compiled with warnings: ./app/checkout/page.tsx — `<img>` could slow LCP, use next/image', 'warn'],
          [52, '✓ Compiled successfully in 31.0s'],
          [55, '✓ Generating static pages (38/38)'],
          [57, 'Route (app)                     Size  First Load JS'],
          [57, '┌ ○ /                          4.1 kB        142 kB'],
          [57, '├ ƒ /checkout                  11.8 kB        168 kB'],
          [57, '└ ƒ /products/[slug]           6.3 kB        151 kB'],
        ] as [number, string, RailwayLogLine['severity']?][])
      : ([
          [20, '> tsc -p tsconfig.build.json'],
          [33, 'tsc finished: no errors'],
        ] as [number, string, RailwayLogLine['severity']?][])),
    [60, 'exporting to docker image format'],
    [64, 'image push: 212 MB in 3.8s'],
    [65, `Build time: ${web ? 65.2 : 41.7} seconds`],
  ];
  return lines.map(([s, message, severity]) => line(t(s), message, severity));
}

/** An access log line's level, by its HTTP status. */
function levelOf(request: string): RailwayLogLine['severity'] {
  if (/ 5\d\d /.test(request)) return 'error';
  return / 4\d\d /.test(request) ? 'warn' : 'info';
}

function deployLogs(start: number, service: string): RailwayLogLine[] {
  const t = (s: number) => start + s * 1000;
  const requests = (from: number, paths: string[]) => paths.map((p, i) => line(t(from + i * 47), p, levelOf(p)));
  if (service === 'rw-web') {
    return [
      line(t(0), 'Starting Container'),
      line(t(1), '▲ Next.js 16.1.0'),
      line(t(1), '- Local:        http://localhost:8080'),
      line(t(2), '✓ Ready in 412ms'),
      ...requests(30, [
        'GET / 200 38ms',
        'GET /products/ridge-parka 200 54ms',
        'GET /checkout 200 71ms',
        'POST /api/basket 200 22ms',
        'GET /products/harbor-tote 200 49ms',
        'GET /favicon.ico 404 2ms',
      ]),
    ];
  }
  if (service === 'rw-api') {
    return [
      line(t(0), 'Starting Container'),
      line(t(1), '{"level":30,"msg":"connected to Postgres","pool":10}'),
      line(t(1), '{"level":30,"msg":"connected to Redis"}'),
      line(t(2), '{"level":30,"msg":"Server listening at http://[::]:8080"}'),
      ...requests(20, [
        'POST /v2/payment-intents 200 184ms order=HS-20931',
        'POST /webhooks/stripe 200 12ms evt=payment_intent.succeeded',
        'POST /v2/refunds 200 233ms order=HS-20874',
        'POST /v2/payment-intents 402 161ms order=HS-20932 card_declined',
        'GET /health 200 3ms',
      ]),
    ];
  }
  if (service === 'rw-worker') {
    return [
      line(t(0), 'Starting Container'),
      line(t(1), 'email-worker 1.8.2: waiting for jobs on queue "emails"'),
      line(t(40), 'sent order-confirmation to 1 recipient (HS-20931) in 412ms'),
      line(t(95), 'sent shipping-update to 1 recipient (HS-20877) in 388ms'),
      line(t(140), 'Postmark answered 429, retrying in 30s', 'warn'),
      line(t(171), 'sent password-reset to 1 recipient in 402ms'),
    ];
  }
  return [
    line(t(0), 'Starting Container'),
    line(t(1), 'LOG:  database system is ready to accept connections'),
    line(t(3600), 'LOG:  checkpoint complete: wrote 1214 buffers (7.4%)'),
  ];
}

/** A deployment's logs. The one deploying in staging gains a line each time it is read again (`since`). */
export function sampleRailwayLogs(deploymentId: string, kind: RailwayLogKind, since: string | null): RailwayLogLine[] {
  const [, env = 'production', service = 'rw-web', index = '0'] =
    /^rw-dep-(production|staging|pr-231)-(rw-[a-z]+)-(\d+)$/.exec(deploymentId) ?? [];
  const page = sampleRailwayDeployments(ENVS.find((e) => e.env === env)?.id ?? '', service);
  const shown = page.deployments[Number(index)];
  if (!shown) return [];
  const start = Date.parse(shown.createdAt);
  const isDatabase = !COMMITS[service];
  if (shown.status === 'DEPLOYING') {
    const build = goodBuild(start - 70_000, service);
    if (kind === 'build') return since ? [] : build;
    const live = deployLogs(start, service).slice(0, 2);
    if (!since) return live;
    return [line(Date.now(), `GET /health 200 ${2 + Math.round(Math.random() * 4)}ms`)];
  }
  if (since) return [];
  if (shown.status === 'FAILED') return kind === 'build' ? failedBuild(start) : [];
  if (kind === 'build')
    return isDatabase
      ? [
          line(
            start,
            `pulling image ${service === 'rw-redis' ? 'redis:8.2' : 'ghcr.io/railwayapp-templates/postgres-ssl:17'}`,
          ),
        ]
      : goodBuild(start, service);
  if (shown.status === 'CRASHED') {
    return [
      line(start + 70_000, 'Starting Container'),
      line(start + 71_000, 'email-worker 1.7.4: waiting for jobs on queue "emails"'),
      line(start + 74_000, 'Error: Postmark rejected the server token (401)', 'error'),
      line(start + 74_000, '    at Client.send (/app/node_modules/postmark/dist/client.js:118:19)', 'error'),
      line(start + 75_000, 'Stopping Container'),
    ];
  }
  return deployLogs(start + 70_000, service);
}

/** A day of a service, every half hour: a busy evening for the shop. */
export function sampleRailwayMetrics(serviceId: string): RailwayServiceMetrics {
  const scale =
    { 'rw-web': 1, 'rw-api': 0.7, 'rw-worker': 0.2, 'rw-postgres': 0.5, 'rw-redis': 0.15 }[serviceId] ?? 0.3;
  const wave = (base: number, swing: number) =>
    Array.from(
      { length: 48 },
      (_, i) =>
        (base + Math.max(0, Math.sin(((i - 14) / 48) * Math.PI * 2)) * swing + Math.sin(i * 1.7) * swing * 0.08) *
        scale,
    );
  return {
    cpu: wave(0.08, 0.34),
    memory: wave(0.42, 0.18),
    networkRx: wave(0.004, 0.02),
    networkTx: wave(0.01, 0.06),
  };
}
