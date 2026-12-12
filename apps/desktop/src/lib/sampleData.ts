import type { Banner, Project, RailwayUsage, Repo, Service, Session, Task, TaskPriority, TaskStatus } from './api';
/*
 * The demo projects of `pnpm dev:web`: Halden, a made-up company, and four projects a project manager would run there.
 * They are what the README and the website show (`pnpm capture`), so keep them believable and consistent.
 */
import type { Doc, Node } from './design/types';

const hour = 3_600_000;
const day = 24 * hour;

export const HOME = '/Users/jules';
export const SESSIONS = `${HOME}/ava/sessions`;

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

type Extra = Partial<
  Pick<
    Task,
    | 'priority'
    | 'version'
    | 'due'
    | 'pullRequest'
    | 'issue'
    | 'description'
    | 'parentId'
    | 'blockedBy'
    | 'estimateMinutes'
    | 'type'
    | 'assignees'
    | 'tags'
    | 'activity'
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

export function sampleProjects(): Project[] {
  const keys: Record<string, string> = {
    'sample-checkout': 'STO',
    'sample-tidewater': 'TID',
    'sample-atlas': 'ATL',
    'sample-relay': 'REL',
  };
  // Keys and numbers as the app gives them: tasks numbered in board order.
  return rawProjects().map((project) => ({
    ...project,
    key: keys[project.id],
    tasks: project.tasks.map((t, i) => ({ ...t, number: i + 1 })),
  }));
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
      services: [
        service('s1', 'Web app', 'https://github.com/halden/store-web', `${HOME}/dev/halden-store`),
        service('s2', 'Payments API', 'https://github.com/halden/payments-api'),
        service('s3', 'Email worker', 'https://gitlab.com/halden/store/email-worker'),
      ],
      tasks: [
        task('t1', 'Wire Stripe Elements into the checkout form', 'inProgress', {
          type: 'epic',
          estimateMinutes: 240,
          assignees: ['p-mara'],
          tags: ['payments'],
          ...p('high'),
          version: '2.5.0',
          services: ['s1'],
          description: stripeTask,
          pullRequest: 'https://github.com/halden/store-web/pull/231',
          due: inDays(4),
          // The Payment Element confirms Payment Intents, not Charges.
          blockedBy: ['t14'],
        }),
        task('t1a', 'Payment Element in place of the card input', 'done', {
          estimateMinutes: 120,
          assignees: ['p-mara'],
          services: ['s1'],
          parentId: 't1',
        }),
        task('t1b', 'Apple Pay button', 'inProgress', { estimateMinutes: 180, services: ['s1'], parentId: 't1' }),
        task('t1c', '3-D Secure challenge', 'todo', {
          estimateMinutes: 90,
          assignees: ['p-tomasz'],
          services: ['s1'],
          parentId: 't1',
        }),
        task('t1c1', 'Test cards for each bank flow', 'todo', {
          type: 'chore',
          estimateMinutes: 60,
          services: ['s1'],
          parentId: 't1c',
        }),
        task('t2', 'Idempotency keys on payment intents', 'inReview', {
          type: 'improvement',
          estimateMinutes: 180,
          assignees: ['p-tomasz'],
          tags: ['payments', 'backend'],
          ...p('urgent'),
          version: '2.5.0',
          services: ['s2'],
          pullRequest: 'https://github.com/halden/payments-api/pull/88',
        }),
        task('t3', 'Partial refunds from the back office', 'inProgress', {
          estimateMinutes: 300,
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
        task('t4', 'Receipt email in the shopper’s language', 'todo', {
          type: 'bug',
          estimateMinutes: 90,
          assignees: ['p-kai'],
          ...p('medium'),
          version: '2.5.0',
          services: ['s3'],
          due: inDays(6),
        }),
        task('t5', 'Coupon codes at checkout', 'waitingForMerge', {
          estimateMinutes: 120,
          assignees: ['p-kai', 'p-copilot'],
          ...p('medium'),
          version: '2.5.0',
          services: ['s1'],
          pullRequest: 'https://github.com/halden/store-web/pull/212',
        }),
        task('t6', 'Tax per country, from the shipping address', 'inTesting', {
          estimateMinutes: 240,
          assignees: ['p-tomasz'],
          ...p('high'),
          version: '2.5.0',
          services: ['s2'],
          pullRequest: 'https://github.com/halden/payments-api/pull/87',
        }),
        task('t7', 'Address autocomplete', 'inTesting', {
          type: 'improvement',
          estimateMinutes: 60,
          assignees: ['p-kai'],
          ...p('low'),
          version: '2.5.0',
          services: ['s1'],
          pullRequest: 'https://github.com/halden/store-web/pull/219',
        }),
        task('t8', 'Load test at 5× the Black Friday peak', 'todo', {
          type: 'chore',
          estimateMinutes: 300,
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
          estimateMinutes: 30,
          assignees: ['you'],
          tags: ['decision'],
          ...p('low'),
          due: inDays(-1),
        }),
        task('t10', 'Saved cards for returning shoppers', 'backlog', {
          estimateMinutes: 480,
          version: '2.6.0',
          services: ['s1', 's2'],
        }),
        task('t11', 'Klarna in Germany and Sweden', 'backlog', {
          estimateMinutes: 960,
          // Klarna comes as a payment method of the Payment Element.
          blockedBy: ['t1'],
          version: '2.6.0',
          services: ['s2'],
        }),
        task('t12', 'Gift cards', 'draft', { assignees: ['p-ines'], tags: ['design'], services: ['s1'] }),
        task('t13', 'Checkout mockups review', 'done', {
          type: 'chore',
          assignees: ['p-ines', 'you'],
          version: '2.5.0',
          services: ['s1'],
        }),
        task('t14', 'Payment Intents in place of Charges', 'done', {
          type: 'improvement',
          assignees: ['p-tomasz'],
          ...p('high'),
          version: '2.5.0',
          services: ['s2'],
          pullRequest: 'https://github.com/halden/payments-api/pull/79',
        }),
        task('t15', 'One-page checkout layout', 'done', {
          assignees: ['p-mara'],
          version: '2.5.0',
          services: ['s1'],
          pullRequest: 'https://github.com/halden/store-web/pull/204',
        }),
        task('t16', 'Checkout end-to-end tests on Safari', 'todo', {
          type: 'chore',
          estimateMinutes: 120,
          tags: ['testing'],
          ...p('medium'),
          version: '2.5.0',
          services: ['s1'],
        }),
        task('t17', 'Webhook retries with backoff', 'todo', {
          type: 'improvement',
          estimateMinutes: 150,
          tags: ['payments', 'backend'],
          ...p('high'),
          version: '2.5.0',
          services: ['s2'],
        }),
      ],
      website: 'https://store.halden.dev/',
      railwayProjectId: 'rw-halden-store',
      icon: ICONS.store,
      path: `${HOME}/dev/halden-store`,
      banner: pattern('rings', 'teal'),
      workspace: null,
      settings: { 'board.wipLimits': { inProgress: 5, inTesting: 2 } },
    },
    {
      id: 'sample-tidewater',
      name: 'Tidewater',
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
          ...p('high'),
          version: '1.0.0',
          services: ['m1', 'm2'],
        }),
        task('m-t2', 'Tide chart for the next seven days', 'inReview', {
          ...p('medium'),
          version: '1.0.0',
          services: ['m1'],
          pullRequest: 'https://github.com/tidewater-surf/tidewater-app/pull/64',
        }),
        task('m-t3', 'Reminder the evening before a lesson', 'todo', {
          ...p('medium'),
          version: '1.0.0',
          services: ['m3'],
        }),
        task('m-t4', 'App Store screenshots and privacy labels', 'todo', {
          ...p('urgent'),
          version: '1.0.0',
          due: inDays(9),
        }),
        task('m-t5', 'Sign in with Apple', 'done', { version: '1.0.0', services: ['m1', 'm2'] }),
        task('m-t6', 'Board rental with a deposit', 'backlog', { version: '1.1.0', services: ['m1', 'm2'] }),
        task('m-t7', 'Wetsuit sizes in the booking form', 'draft', { services: ['m1'] }),
      ],
      website: 'https://tidewater.surf/',
      icon: ICONS.tidewater,
      path: `${HOME}/dev/tidewater`,
      banner: pattern('waves', 'blue'),
      workspace: null,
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
          ...p('high'),
          version: '3.2.0',
          services: ['a2'],
        }),
        task('a-t2', 'API reference from the OpenAPI file', 'inTesting', {
          ...p('medium'),
          version: '3.2.0',
          services: ['a1'],
          pullRequest: 'https://github.com/halden/atlas/pull/310',
        }),
        task('a-t3', 'Dark mode for code samples', 'todo', { ...p('low'), version: '3.2.0', services: ['a1'] }),
        task('a-t4', 'Broken links checker in CI', 'done', { version: '3.1.0', services: ['a1'] }),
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
          ...p('medium'),
          assignees: ['you'],
          version: '0.9.0',
          services: ['r1'],
        }),
        task('r-t2', 'Release notes written from the merged pull requests', 'todo', {
          ...p('low'),
          version: '0.9.0',
          services: ['r2'],
        }),
        task('r-t3', 'Postgres 17 on staging', 'done', { version: '0.8.0', services: ['r1'] }),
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
      ...s,
      type: 'chore',
      ...p('high'),
      version: '0.5.0-exp.7',
      tags: ['website'],
      activity: [by('Developer', 'todo', 'inProgress', 40 * 60_000)],
    }),
    task('ava-2', 'Members an agent starts run in their own session', 'done', {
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
      ...s,
      type: 'improvement',
      version: '0.5.0-exp.5',
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/316',
    }),
    task('ava-4', 'A Cloudflare tab: zone, DNS, R2 and deployments', 'done', {
      ...s,
      version: '0.5.0-exp.4',
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/314',
    }),
    task('ava-5', 'Railway: the environment as a canvas', 'done', {
      ...s,
      version: '0.5.0-exp.4',
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/313',
    }),
    task('ava-6', 'A per-project orchestrator that starts members', 'done', {
      ...s,
      ...p('high'),
      version: '0.5.0-exp.3',
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/311',
    }),
    task('ava-7', 'Tasks that block others', 'inTesting', {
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
      ...s,
      type: 'improvement',
      version: '0.5.0-exp.7',
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/319',
    }),
    task('ava-9', 'Shared boards keep their services and deletes', 'inReview', {
      ...s,
      type: 'bug',
      ...p('high'),
      version: '0.5.0-exp.7',
      tags: ['sync'],
      pullRequest: 'https://github.com/TheoBIET/AVA-Code/pull/321',
    }),
    task('ava-10', 'Hermes on Signal', 'todo', { ...s, ...p('medium'), tags: ['hermes'] }),
    task('ava-11', 'Windows build', 'todo', { ...s, ...p('low'), type: 'chore' }),
    task('ava-12', 'A public link to the profile page', 'backlog', { ...s, tags: ['profile'] }),
    task('ava-13', 'Linux: AppImage updates in place', 'backlog', { ...s, type: 'improvement', tags: ['linux'] }),
    task('ava-14', 'Keys in ~/.ava/config.json, not the keychain', 'done', {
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

/** The sessions (git worktrees) of each project, by the name of its folder. */
export const sampleSessions: Record<string, Session[]> = {
  // AVA Code's own sessions, in the dogfood demo: its agents at work on its board's tasks.
  'ava-code': [
    session('ava-code', 'Demo clips', 'claude', {
      taskId: 'ava-1',
      memberId: 'm-ava-dev',
      changes: 9,
      ahead: 3,
      subject: 'showcase: a capture per clip',
      ago: 12 * 60_000,
    }),
    session('ava-code', 'Shared boards', 'codex', {
      taskId: 'ava-9',
      memberId: 'm-ava-review',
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
    }),
    // The team's Developer works here: its face shows, Claude Code in its badge.
    session('halden-store', 'Apple Pay', 'claude', {
      taskId: 't1b',
      memberId: 'm-dev',
      changes: 2,
      ahead: 1,
      subject: 'Apple Pay button on the payment step',
      ago: 9 * 60_000,
    }),
    session('halden-store', 'Partial refunds', 'codex', {
      taskId: 't3',
      changes: 1,
      ahead: 6,
      subject: 'Refunds: partial amounts and the webhook',
      ago: 3 * hour,
    }),
    session('halden-store', 'Idempotency keys', 'claude', {
      taskId: 't2',
      ahead: 3,
      behind: 1,
      subject: 'Store the idempotency key with the intent',
      ago: 20 * hour,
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
  ],
  // Tidewater's sessions are worktrees of its two clones, each in the sessions folder of its repository.
  tidewater: [
    session('tidewater-app', 'Offline bookings', 'claude', {
      taskId: 'm-t1',
      serviceId: 'm1',
      changes: 7,
      ahead: 2,
      subject: 'Queue bookings made offline',
      ago: 40 * 60_000,
    }),
    session('bookings-api', 'Sync endpoint', 'codex', {
      taskId: 'm-t1',
      serviceId: 'm2',
      changes: 2,
      ahead: 3,
      subject: 'Accept a batch of offline bookings',
      ago: 2 * hour,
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
  { kind: 'claude', cwd: `${SESSIONS}/tidewater-app/offline-bookings`, elapsed: 1_460, cpu: 6.1, memory: 860e6 },
  { kind: 'claude', cwd: `${SESSIONS}/atlas/search-v2`, elapsed: 430, cpu: 2.2, memory: 540e6 },
];

/** Files whose contents the demo shows as they are; the others are made up from their extension. */
export const sampleTexts: Record<string, string> = {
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
  'apps/web/src/checkout/CouponField.tsx',
  'apps/web/src/checkout/pay.ts',
  'apps/web/src/checkout/stripe.ts',
  'docs/architecture.md',
  'node_modules/react/index.js',
  'packages/checkout/package.json',
  'packages/checkout/src/index.ts',
  'packages/ui/package.json',
  'packages/ui/src/button.tsx',
  'packages/ui/src/input.tsx',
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

/** The design file of the Halden Store demo project, the one the browser's Design view opens. */
export const SAMPLE_DESIGN_PROJECT = 'sample-checkout';
export const SAMPLE_DESIGN_FILE = 'design/app.design.json';

/** The shadcn "neutral" theme, as `default_tokens()` in the backend's model.rs has it. */
const sampleTokens = (): Doc['tokens'] => {
  const shared = { radius: '0.625rem', 'font-sans': 'ui-sans-serif, system-ui, sans-serif' };
  return {
    light: {
      background: 'oklch(1 0 0)',
      foreground: 'oklch(0.145 0 0)',
      primary: 'oklch(0.205 0 0)',
      'primary-foreground': 'oklch(0.985 0 0)',
      muted: 'oklch(0.97 0 0)',
      'muted-foreground': 'oklch(0.556 0 0)',
      border: 'oklch(0.922 0 0)',
      accent: 'oklch(0.97 0 0)',
      destructive: 'oklch(0.577 0.245 27.325)',
      ...shared,
    },
    dark: {
      background: 'oklch(0.145 0 0)',
      foreground: 'oklch(0.985 0 0)',
      primary: 'oklch(0.922 0 0)',
      'primary-foreground': 'oklch(0.205 0 0)',
      muted: 'oklch(0.269 0 0)',
      'muted-foreground': 'oklch(0.708 0 0)',
      border: 'oklch(1 0 0 / 10%)',
      accent: 'oklch(0.269 0 0)',
      destructive: 'oklch(0.704 0.191 22.216)',
      ...shared,
    },
  };
};

/** Halden's checkout flow as three iPhone screens: Cart, Checkout and Order confirmed. */
export function sampleDesign(): Doc {
  const nodes: Record<string, Node> = {};
  const top: string[] = [];
  const put = (node: Node, parent: string | null) => {
    nodes[node.id] = { ...node, parent };
    const holder = parent ? nodes[parent] : undefined;
    if (holder) (holder.children ??= []).push(node.id);
    else top.push(node.id);
    return node.id;
  };
  const font = (size: number, weight: number) => ({ family: 'ui-sans-serif, system-ui, sans-serif', size, weight });
  const color = (name: string) => [{ color: `var(--${name})` }];
  const frame = (id: string, name: string, parent: string | null, extra: Partial<Node>) =>
    put({ id, type: 'frame', name, layout: { mode: 'flex', direction: 'column' }, ...extra }, parent);
  const text = (id: string, parent: string, value: string, size: number, weight: number, fg = 'foreground') =>
    put({ id, type: 'text', name: value, text: value, font: font(size, weight), fills: color(fg) }, parent);
  const icon = (id: string, parent: string, name: string, size: number, fg = 'foreground') =>
    put({ id, type: 'icon', name, icon: name, width: size, height: size, iconStroke: 2, fills: color(fg) }, parent);
  const screen = (id: string, name: string, x: number) =>
    frame(id, name, null, {
      x,
      y: 0,
      width: 390,
      height: 844,
      fills: color('background'),
      layout: { mode: 'flex', direction: 'column', gap: 16, padding: [64, 20, 32, 20] },
    });
  const header = (id: string, parent: string, title: string, glyph: string) => {
    frame(id, 'Header', parent, {
      sizing: { h: 'fill' },
      layout: { mode: 'flex', direction: 'row', align: 'center', justify: 'between' },
    });
    text(`${id}-title`, id, title, 24, 700);
    icon(`${id}-icon`, id, glyph, 24);
  };
  const row = (id: string, parent: string, left: string, right: string, weight = 500) => {
    frame(id, left, parent, {
      sizing: { h: 'fill' },
      layout: { mode: 'flex', direction: 'row', align: 'center', justify: 'between' },
    });
    text(`${id}-l`, id, left, 16, weight);
    text(`${id}-r`, id, right, 16, weight, weight > 500 ? 'foreground' : 'muted-foreground');
  };
  const button = (id: string, parent: string, label: string) => {
    frame(id, 'Primary button', parent, {
      sizing: { h: 'fill' },
      height: 48,
      radius: [10, 10, 10, 10],
      fills: color('primary'),
      layout: { mode: 'flex', direction: 'row', align: 'center', justify: 'center' },
    });
    text(`${id}-label`, id, label, 16, 600, 'primary-foreground');
  };
  const field = (id: string, parent: string, label: string, value: string) => {
    frame(id, label, parent, { sizing: { h: 'fill' }, layout: { mode: 'flex', direction: 'column', gap: 6 } });
    text(`${id}-label`, id, label, 13, 500, 'muted-foreground');
    frame(`${id}-input`, `${label} input`, id, {
      sizing: { h: 'fill' },
      height: 44,
      radius: [8, 8, 8, 8],
      strokes: [{ color: 'var(--border)', width: 1 }],
      layout: { mode: 'flex', direction: 'row', align: 'center', padding: [0, 12, 0, 12] },
    });
    text(`${id}-value`, `${id}-input`, value, 15, 400);
  };
  const divider = (id: string, parent: string) =>
    put({ id, type: 'rect', name: 'Divider', height: 1, sizing: { h: 'fill' }, fills: color('border') }, parent);

  screen('cart', 'Cart', 0);
  header('cart-header', 'cart', 'Cart', 'shopping-cart');
  row('cart-1', 'cart', 'Halden wool throw, 130 x 180', '89,00 €');
  row('cart-2', 'cart', 'Oak serving board', '42,00 €');
  row('cart-3', 'cart', 'Linen napkins, set of 4', '28,00 €');
  divider('cart-divider', 'cart');
  row('cart-shipping', 'cart', 'Shipping', 'Free');
  row('cart-total', 'cart', 'Total', '159,00 €', 700);
  button('cart-button', 'cart', 'Go to checkout');

  screen('checkout', 'Checkout', 470);
  header('checkout-header', 'checkout', 'Checkout', 'credit-card');
  field('checkout-email', 'checkout', 'Email', 'mara.lindqvist@example.com');
  field('checkout-card', 'checkout', 'Card number', '4242 4242 4242 4242');
  frame('checkout-split', 'Expiry and CVC', 'checkout', {
    sizing: { h: 'fill' },
    layout: { mode: 'flex', direction: 'row', gap: 12 },
  });
  field('checkout-expiry', 'checkout-split', 'Expiry', '04 / 28');
  field('checkout-cvc', 'checkout-split', 'CVC', '123');
  button('checkout-button', 'checkout', 'Pay 159,00 €');

  screen('confirmed', 'Order confirmed', 940);
  frame('confirmed-body', 'Body', 'confirmed', {
    sizing: { h: 'fill', v: 'fill' },
    layout: { mode: 'flex', direction: 'column', gap: 16, align: 'center', justify: 'center' },
  });
  icon('confirmed-icon', 'confirmed-body', 'circle-check', 64);
  text('confirmed-title', 'confirmed-body', 'Order confirmed', 24, 700);
  put(
    {
      id: 'confirmed-note',
      type: 'text',
      name: 'Note',
      text: 'Order HS-20418 is on its way. A receipt is in your inbox.',
      font: font(15, 400),
      textAlign: 'center',
      width: 280,
      fills: color('muted-foreground'),
    },
    'confirmed-body',
  );
  button('confirmed-button', 'confirmed', 'Back to the store');

  return { version: 1, pages: [{ id: 'page-1', name: 'Checkout', children: top }], nodes, tokens: sampleTokens() };
}
