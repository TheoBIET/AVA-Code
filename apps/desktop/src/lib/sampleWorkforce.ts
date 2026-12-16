/*
 * The demo company's workforce for `pnpm dev:web`: Halden's bots, the teams of its projects, their messages and what
 * the agents did today. Believable, like the rest of `sampleData.ts`: the README and the website show it.
 */
import type { AgentEvent, Bot, Member, Project, TeamMessage } from './api';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

function bot(id: string, name: string, role: string, emoji: string, color: string, extra: Partial<Bot> = {}): Bot {
  return {
    id,
    slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    name,
    role,
    emoji,
    // Every bot is an AVA, the one its id gives it unless it has its own (`ava`).
    avatar: 'ava',
    color,
    description: '',
    instructions: '',
    skills: [],
    runtimes: ['claude', 'codex'],
    model: null,
    createdAt: Date.now() - 30 * day,
    ...extra,
  };
}

export function sampleBots(): Bot[] {
  return [
    bot('bot-dev', 'Developer', 'Fullstack developer', '🛠️', 'blue', {
      ava: { body: 'body-blue', eyes: 'eyes-original', accessories: ['acc-gaming-headset', 'acc-hoodie-zip'] },
      description: 'Ships small, tested changes and says what is left.',
      instructions:
        '- Read the task and the code around it before changing anything.\n- Small, focused changes with tests; run the checks before saying it is done.',
      skills: ['TypeScript', 'React', 'Node.js', 'PostgreSQL'],
    }),
    bot('bot-review', 'Code Reviewer', 'Reviews changes before they merge', '🔍', 'yellow', {
      instructions:
        '- Real problems first: bugs, regressions, missing tests. No style nits.\n- Change nothing yourself.',
      ava: { body: 'body-lavender', eyes: 'eyes-determined', accessories: ['acc-square-glasses', 'acc-button-shirt'] },
      skills: ['code review', 'security', 'testing'],
      runtimes: ['codex', 'claude'],
    }),
    bot('bot-qa', 'QA Engineer', 'Tests what was built', '🧪', 'green', {
      instructions: '- Try the change as a shopper would, then the edge cases.\n- A failing test for each bug found.',
      ava: { body: 'body-mint', eyes: 'eyes-happy', accessories: ['acc-hard-hat'] },
      skills: ['Playwright', 'testing', 'bug reports'],
    }),
    bot('bot-arch', 'Architect', 'Designs before building', '📐', 'purple', {
      ava: { body: 'body-graphite', eyes: 'eyes-original', accessories: ['acc-monocle', 'acc-tie'] },
      skills: ['architecture', 'planning'],
      // On OpenCode, with the model Halden serves on its own machines (a provider of opencode.json).
      runtimes: ['opencode', 'claude'],
      model: 'halden-llm/qwen3-coder-480b',
    }),
  ];
}

function member(id: string, botId: string, runtime: Member['runtime'], extra: Partial<Member> = {}): Member {
  return {
    id,
    botId,
    runtime,
    model: null,
    instructions: '',
    autonomy: 'edits',
    enabled: true,
    createdAt: Date.now() - 20 * day,
    ...extra,
  };
}

/** Every global bot is a member of the team, on, unless it already is one (on or turned off). */
export function joinGlobals(team: NonNullable<Project['team']>, bots: Bot[]): NonNullable<Project['team']> {
  const missing = bots.filter((b) => !team.members.some((m) => m.botId === b.id));
  if (!missing.length) return team;
  return {
    ...team,
    members: [...team.members, ...missing.map((b) => member(crypto.randomUUID(), b.id, null, { autonomy: 'ask' }))],
  };
}

/** The projects with their teams, and tasks given to members. */
export function withTeams(projects: Project[]): Project[] {
  const teams: Record<string, { team: NonNullable<Project['team']>; assignees: Record<string, string> }> = {
    'sample-checkout': {
      team: {
        bots: [
          bot('bot-payments', 'Payments Specialist', 'Stripe, refunds and taxes', '💳', 'teal', {
            instructions: '- Every money flow has an idempotency key.\n- Test with the test cards of each bank flow.',
            ava: { body: 'body-gold', eyes: 'eyes-wink', accessories: ['acc-cap'] },
            skills: ['Stripe', 'payments', 'taxes'],
            runtimes: ['claude'],
          }),
        ],
        members: [
          member('m-dev', 'bot-dev', 'claude', {
            instructions: 'The checkout ships before the spring sale (March 2): keep changes small.',
          }),
          member('m-review', 'bot-review', 'claude'),
          member('m-qa', 'bot-qa', 'claude'),
          member('m-pay', 'bot-payments', 'claude', { autonomy: 'ask' }),
          // The checkout needs no architecture work before the sale: turned off here.
          member('m-arch', 'bot-arch', null, { enabled: false }),
        ],
        // The people the store's tasks go to besides Jules (the user), and Mara's own review bot.
        people: [
          { id: 'p-mara', name: 'Mara Lindqvist', login: 'mara-lindqvist' },
          { id: 'p-kai', name: 'Kai Okafor', login: 'kai-okafor' },
          { id: 'p-tomasz', name: 'Tomasz Wróbel', login: 'twrobel' },
          { id: 'p-ines', name: 'Inès Carvalho', login: 'ines-carvalho' },
          { id: 'p-copilot', name: 'Copilot', owner: 'p-mara' },
        ],
        // The store's org chart: the orchestrator under Jules, an engineering and a quality department under it,
        // payments under the Developer, and Mara's Copilot under Mara.
        chart: {
          nodes: [
            { id: 'you', x: 420, y: 0 },
            { id: 'orchestrator', x: 420, y: 130 },
            { id: 'm-dev', x: 150, y: 300 },
            { id: 'm-arch', x: 360, y: 300 },
            { id: 'm-pay', x: 150, y: 420 },
            { id: 'm-review', x: 630, y: 300 },
            { id: 'm-qa', x: 840, y: 300 },
            { id: 'p-mara', x: 660, y: 0 },
            { id: 'p-kai', x: 870, y: 0 },
            { id: 'p-tomasz', x: 1080, y: 0 },
            { id: 'p-ines', x: 870, y: 130 },
            { id: 'p-copilot', x: 660, y: 130 },
          ],
          departments: [
            { id: 'd-eng', name: 'Engineering', color: 'blue', x: 120, y: 250, width: 450, height: 250 },
            { id: 'd-quality', name: 'Quality', color: 'green', x: 600, y: 250, width: 450, height: 130 },
          ],
          links: [
            { report: 'orchestrator', manager: 'you' },
            { report: 'm-dev', manager: 'orchestrator' },
            { report: 'm-arch', manager: 'orchestrator' },
            { report: 'm-review', manager: 'orchestrator' },
            { report: 'm-qa', manager: 'orchestrator' },
            { report: 'm-pay', manager: 'm-dev' },
            { report: 'p-copilot', manager: 'p-mara' },
          ],
        },
      },
      assignees: { t1b: 'm-dev', t1c: 'm-pay', t2: 'm-review', t3: 'm-pay', t6: 'm-qa', t1c1: 'm-qa' },
    },
    // AVA Code's own team, in the dogfood demo: Claude builds, Codex reviews.
    'sample-ava': {
      team: {
        bots: [],
        members: [
          member('m-ava-dev', 'bot-dev', 'claude', { autonomy: 'full' }),
          member('m-ava-review', 'bot-review', 'codex'),
          member('m-ava-qa', 'bot-qa', 'claude'),
          member('m-ava-arch', 'bot-arch', 'claude', { enabled: false }),
        ],
      },
      assignees: {
        'ava-1': 'm-ava-dev',
        'ava-2': 'm-ava-dev',
        'ava-7': 'm-ava-qa',
        'ava-8': 'm-ava-qa',
        'ava-9': 'm-ava-review',
        'ava-10': 'm-ava-dev',
      },
    },
    'sample-tidewater': {
      team: { bots: [], members: [member('m-tide-dev', 'bot-dev', 'codex')] },
      assignees: { 'm-t1': 'm-tide-dev' },
    },
    'sample-atlas': {
      team: {
        bots: [],
        members: [member('m-atlas-dev', 'bot-dev', 'claude'), member('m-atlas-arch', 'bot-arch', 'claude')],
      },
      assignees: { 'a-t1': 'm-atlas-dev' },
    },
  };
  const bots = sampleBots();
  return projects.map((project) => {
    const found = teams[project.id];
    if (!found) return { ...project, team: joinGlobals({ bots: [], members: [] }, bots) };
    return {
      ...project,
      team: joinGlobals(found.team, bots),
      tasks: project.tasks.map((t) => {
        const member = found.assignees[t.id];
        return member ? { ...t, assignees: [...(t.assignees ?? []), member] } : t;
      }),
    };
  });
}

export function sampleMessages(): TeamMessage[] {
  const message = (
    id: string,
    ago: number,
    from: string,
    to: string,
    kind: TeamMessage['kind'],
    body: string,
    taskId: string | null = null,
    read = true,
  ): TeamMessage => ({
    id,
    projectId: 'sample-checkout',
    at: Date.now() - ago,
    from,
    to,
    kind,
    taskId,
    body,
    readBy: read ? [from, 'you'] : [from],
  });
  return [
    message(
      'msg1',
      3 * hour,
      'lead',
      'member:m-dev',
      'delegation',
      'Over to you: “Apple Pay button”. The Payment Element is in: add the wallet button above it.',
      't1b',
    ),
    message(
      'msg2',
      2 * hour,
      'm-pay',
      'member:m-review',
      'review',
      'Please review “Idempotency keys on payment intents”. Keys come from the cart id and its version.',
      't2',
    ),
    message(
      'msg3',
      70 * minute,
      'm-review',
      'member:m-pay',
      'result',
      'Two points: the retry path reuses a stale version, and there is no test for the double click.',
      't2',
    ),
    message(
      'msg4',
      25 * minute,
      'm-pay',
      'lead',
      'blocker',
      'Partial refunds need the back office role `refunds:write`, which only the user can grant in Stripe.',
      't3',
      false,
    ),
    message(
      'msg5',
      8 * minute,
      'm-dev',
      'team',
      'message',
      'Apple Pay shows on Safari; checking the domain file next.',
      't1b',
      false,
    ),
  ];
}

export function sampleEvents(): AgentEvent[] {
  let id = 0;
  const event = (
    ago: number,
    memberId: string,
    kind: string,
    detail: string | null,
    extra: Partial<AgentEvent> = {},
  ) => ({
    id: ++id,
    at: Date.now() - ago,
    projectId: 'sample-checkout',
    memberId: memberId || null,
    cwd: '/Users/jules/ava/sessions/halden-store/apple-pay',
    runtime: 'claude' as const,
    kind,
    detail,
    taskId: null,
    to: null,
    ...extra,
  });
  return [
    event(40 * minute, 'm-pay', 'started', 'Payments Specialist', {
      cwd: '/Users/jules/ava/sessions/halden-store/refunds',
    }),
    event(30 * minute, 'm-pay', 'reading', 'payments-api/src/refunds.ts', {
      cwd: '/Users/jules/ava/sessions/halden-store/refunds',
    }),
    event(25 * minute, 'm-pay', 'blocked', 'Partial refunds need the back office role refunds:write…', {
      cwd: '/Users/jules/ava/sessions/halden-store/refunds',
      taskId: 't3',
    }),
    event(20 * minute, 'm-dev', 'started', 'Developer'),
    event(15 * minute, 'm-dev', 'claimed', 'Apple Pay button', { taskId: 't1b' }),
    event(9 * minute, 'm-dev', 'editing', 'src/checkout/ApplePayButton.tsx'),
    event(4 * minute, 'm-dev', 'testing', 'pnpm test checkout'),
    event(2 * minute, 'm-qa', 'started', 'QA Engineer', {
      cwd: '/Users/jules/ava/sessions/halden-store/tax-per-country',
    }),
    event(1 * minute, 'm-qa', 'waiting', 'Claude needs your permission to use Bash', {
      cwd: '/Users/jules/ava/sessions/halden-store/tax-per-country',
    }),
    // The reviewer reads the README, the architect researches in another project, and a Codex session of its own
    // (no member) runs: the room shows the library and the desks.
    event(30_000, 'm-review', 'reading', 'README.md', {
      cwd: '/Users/jules/ava/sessions/halden-store/review',
    }),
    event(20_000, 'm-atlas-arch', 'researching', 'event sourcing for the ledger', {
      projectId: 'sample-atlas',
      cwd: '/Users/jules/ava/sessions/atlas/ledger',
    }),
    event(14 * minute, '', 'running', 'cargo check', {
      memberId: null,
      runtime: 'codex',
      cwd: '/Users/jules/ava/sessions/halden-store/partial-refunds',
    }),
    // The sessions' own agents, as the home lists them: one asks before it migrates, the others work.
    event(12 * minute, '', 'waiting', 'Codex asks to run pnpm db:migrate', {
      memberId: null,
      runtime: 'codex',
      cwd: '/Users/jules/ava/sessions/halden-store/partial-refunds',
    }),
    event(50_000, '', 'editing', 'apps/web/src/checkout/ApplePayButton.tsx', {
      memberId: null,
      cwd: '/Users/jules/ava/sessions/halden-store/stripe-elements',
    }),
    event(70_000, '', 'testing', 'xcodebuild test -scheme Tidewater', {
      memberId: null,
      projectId: 'sample-tidewater',
      cwd: '/Users/jules/ava/sessions/tidewater-app/offline-bookings',
    }),
    event(25_000, '', 'reading', 'packages/search/synonyms.json', {
      memberId: null,
      projectId: 'sample-atlas',
      cwd: '/Users/jules/ava/sessions/atlas/search-v2',
    }),
    // Claude Code ran out of its 5-hour window while it answered the review of the idempotency keys: the session, its
    // card and the inbox offer to go on with another account or Codex (lib/limits.ts).
    event(48 * minute, '', 'prompt', 'Address the review: store the key with the intent, and test a replay', {
      memberId: null,
      cwd: '/Users/jules/ava/sessions/halden-store/idempotency-keys',
    }),
    event(41 * minute, '', 'editing', 'services/payments/src/intents.ts', {
      memberId: null,
      cwd: '/Users/jules/ava/sessions/halden-store/idempotency-keys',
    }),
    event(36 * minute, '', 'limited', 'You’ve hit your limit · resets 6pm (Europe/Paris)', {
      memberId: null,
      cwd: '/Users/jules/ava/sessions/halden-store/idempotency-keys',
      taskId: 't2',
      account: 'claude-default',
    }),
    event(36 * minute, '', 'idle', null, {
      memberId: null,
      cwd: '/Users/jules/ava/sessions/halden-store/idempotency-keys',
    }),
  ];
}
