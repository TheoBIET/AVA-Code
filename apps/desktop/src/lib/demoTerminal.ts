/*
 * What a terminal shows in `pnpm dev:web`, where there is no shell: a recorded agent session played back, so the
 * Code tab looks as it does in the app (screenshots, the website's GIFs). Never used in the app itself.
 *
 * A team member started on a task plays its work on that task, and moves the task on the board as it goes; the
 * project's orchestrator waits for a request, typed in its terminal, and starts members on the tasks that are ready.
 */
import { demoAgents } from './browserBackend';

/** Written after `wait` ms; `act` is what the agent does in AVA at that moment (the board, its hooks). */
type Step = { text: string; wait: number; typed?: boolean; act?: () => void };

const ESC = '\x1b[';
const reset = `${ESC}0m`;
const dim = (s: string) => `${ESC}2m${s}${reset}`;
const bold = (s: string) => `${ESC}1m${s}${reset}`;
const orange = (s: string) => `${ESC}38;5;173m${s}${reset}`;
const green = (s: string) => `${ESC}32m${s}${reset}`;
const red = (s: string) => `${ESC}31m${s}${reset}`;
const added = (s: string) => `${ESC}48;2;24;58;38m${ESC}38;2;190;235;200m${s}${reset}`;
const removed = (s: string) => `${ESC}48;2;70;28;32m${ESC}38;2;245;190;190m${s}${reset}`;
const nl = '\r\n';

/** Claude Code's welcome box, its right edge lined up whatever the lines hold. */
function welcome(cwd: string): string {
  const width = 58;
  const lines = [
    `${orange('✻')} ${bold('Welcome to Claude Code!')}`,
    '',
    `  ${dim('/help for help, /status for your current setup')}`,
    '',
    `  ${dim(`cwd: ${cwd}`)}`,
  ];
  // oxlint-disable-next-line no-control-regex
  const visible = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '').length;
  const row = (s: string) =>
    `${orange('│')} ${s}${' '.repeat(Math.max(0, width - 2 - visible(s)))} ${orange('│')}${nl}`;
  return `${orange(`╭${'─'.repeat(width)}╮`)}${nl}${lines.map(row).join('')}${orange(`╰${'─'.repeat(width)}╯`)}${nl}${nl}`;
}

const tool = (name: string, args: string) => `${green('⏺')} ${bold(name)}(${args})${nl}`;
const result = (text: string) => `  ${dim('⎿')}  ${text}${nl}`;
const say = (text: string) => `${nl}⏺ ${text}${nl}${nl}`;

const claude: Step[] = [
  { text: welcome('~/ava/sessions/halden-store/stripe-elements'), wait: 400 },
  { text: `${bold('>')} `, wait: 300 },
  {
    text: 'Wire Stripe Elements into the checkout form, as the task on the board says. Keep the coupon field.',
    wait: 900,
    typed: true,
  },
  { text: nl, wait: 500 },
  { text: say("I'll read the checkout form and the payment helper first."), wait: 700 },
  { text: tool('Read', 'apps/web/src/checkout/CheckoutForm.tsx') + result('Read 142 lines'), wait: 500 },
  { text: tool('Read', 'apps/web/src/checkout/pay.ts') + result('Read 38 lines'), wait: 500 },
  {
    text: `${tool('ava-board - update_task', 'status: "inProgress"')}${result('Moved "Wire Stripe Elements into the checkout form" to In progress')}`,
    wait: 900,
  },
  {
    text:
      say('The card field is a plain input today. Replacing it with the Payment Element:') +
      tool('Update', 'apps/web/src/checkout/CheckoutForm.tsx') +
      result(`Updated with ${green('24 additions')} and ${red('9 removals')}`) +
      `      ${dim('31')}   <form onSubmit={submit} className="checkout">${nl}` +
      `      ${dim('32')} ${removed('-   <CardInput value={card} onChange={setCard} />            ')}${nl}` +
      `      ${dim('32')} ${added('+   <Elements stripe={stripe} options={{ clientSecret }}>  ')}${nl}` +
      `      ${dim('33')} ${added('+     <PaymentElement options={{ layout: "tabs" }} />       ')}${nl}` +
      `      ${dim('34')} ${added('+   </Elements>                                           ')}${nl}` +
      `      ${dim('35')}     <CouponField value={coupon} onChange={setCoupon} />${nl}`,
    wait: 1400,
  },
  {
    text: `${nl}${tool('Bash', 'pnpm --filter @halden/web test checkout')}${result(`${green('✓')} 14 tests passed ${dim('(2.1s)')}`)}`,
    wait: 1200,
  },
  {
    text: `${say('The form now confirms the payment with 3-D Secure when the bank asks for it. Next: the Apple Pay button.')}`,
    wait: 800,
  },
];

/** Claude Code's spinner, still turning once the recording is played: the agent is at work, not done. */
const SPINNER = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
const spinning = (frame: number) =>
  `\r${orange(SPINNER[frame % SPINNER.length] ?? '✻')} Wiring the Apple Pay button… ${dim(`(${Math.floor(frame / 8)}s · esc to interrupt)`)}`;

const codex: Step[] = [
  { text: `${bold('>_ OpenAI Codex')} ${dim('(research preview)')}${nl}${nl}`, wait: 300 },
  {
    text: `${dim('model:')} gpt-6-astra   ${dim('directory:')} ~/ava/sessions/halden-store/refund-endpoint${nl}${nl}`,
    wait: 400,
  },
  { text: `${bold('user')}${nl}`, wait: 200 },
  { text: 'Add partial refunds to the refund endpoint, with the webhook.', wait: 600, typed: true },
  { text: `${nl}${nl}${bold('codex')}${nl}Reading src/refunds.rs and the webhook handler.${nl}${nl}`, wait: 900 },
  { text: `${dim('$')} cargo test refunds${nl}${green('test result: ok.')} 22 passed; 0 failed${nl}`, wait: 0 },
];

/** The member's work on a task of the demo: what it reads, the change it makes, how it checks it, its pull request. */
type Work = {
  intro: string;
  reads: [path: string, lines: number][];
  edit: { path: string; added: number; removed: number; diff: [sign: '+' | '-' | ' ', line: number, code: string][] };
  check: [command: string, passed: string];
  /** How it opens its pull request: GitHub's CLI unless the repository is elsewhere. */
  ship?: string;
  pr: string;
  done: string;
};

/** The tasks the website's clips show, by title; any other task gets a plain look at the project. */
const WORK: Record<string, Work> = {
  'Show delivery dates at checkout': {
    intro: 'I’ll read the shipping step and the carriers’ rates first.',
    reads: [
      ['apps/web/src/checkout/ShippingStep.tsx', 96],
      ['packages/api/src/shipping/rates.ts', 58],
    ],
    edit: {
      path: 'apps/web/src/checkout/ShippingStep.tsx',
      added: 18,
      removed: 3,
      diff: [
        [' ', 41, '<RadioOption key={rate.id} value={rate.id}>'],
        ['-', 42, '  {rate.carrier} · {formatMoney(rate.price)}'],
        ['+', 42, '  <span>{rate.carrier} · {formatMoney(rate.price)}</span>'],
        ['+', 43, '  <DeliveryWindow from={rate.minDays} to={rate.maxDays} />'],
        [' ', 44, '</RadioOption>'],
      ],
    },
    check: ['pnpm --filter @halden/web test shipping', '9 tests passed'],
    pr: 'https://github.com/halden/store-web/pull/238',
    done: 'Each shipping option now says when the parcel arrives (“Arrives Thu 11 – Fri 12”), from the carrier’s days and the warehouse cut-off. Pull request #238 is ready for review.',
  },
  'Receipt email in the shopper’s language': {
    intro: 'The receipt is rendered in English whatever the order’s locale. Reading the template and the order first.',
    reads: [
      ['src/templates/receipt.tsx', 120],
      ['src/orders/locale.ts', 31],
    ],
    edit: {
      path: 'src/templates/receipt.tsx',
      added: 14,
      removed: 6,
      diff: [
        ['-', 12, "const t = translations['en'];"],
        ['+', 12, 'const t = translations[order.locale] ?? translations.en;'],
        ['+', 13, 'const money = moneyFormat(order.locale, order.currency);'],
      ],
    },
    check: ['pnpm test receipt', '12 tests passed'],
    ship: 'glab mr create --fill --target-branch main',
    pr: 'https://gitlab.com/halden/store/email-worker/-/merge_requests/41',
    done: 'Receipts follow the order’s locale now (fr, de, sv, en), prices included.',
  },
  'Checkout end-to-end tests on Safari': {
    intro: 'Safari has no end-to-end tests yet. I’ll add a WebKit project to Playwright and walk the checkout in it.',
    reads: [
      ['playwright.config.ts', 41],
      ['e2e/checkout.spec.ts', 88],
    ],
    edit: {
      path: 'playwright.config.ts',
      added: 9,
      removed: 1,
      diff: [
        [' ', 18, 'projects: ['],
        ['+', 19, "  { name: 'safari', use: { ...devices['Desktop Safari'] } },"],
        ['+', 20, "  { name: 'iphone', use: { ...devices['iPhone 15'] } },"],
      ],
    },
    check: ['pnpm exec playwright test checkout --project safari --project iphone', '14 passed'],
    pr: 'https://github.com/halden/store-web/pull/239',
    done: 'The checkout runs end to end in Safari and on an iPhone, in CI too. One fix on the way: the coupon field lost focus on iOS.',
  },
  'Webhook retries with backoff': {
    intro: 'A failed webhook is dropped today. Reading the handler and the queue first.',
    reads: [
      ['src/webhooks/handler.rs', 134],
      ['src/queue.rs', 77],
    ],
    edit: {
      path: 'src/webhooks/handler.rs',
      added: 31,
      removed: 5,
      diff: [
        ['-', 52, 'deliver(&event).await?;'],
        ['+', 52, 'retry(Backoff::exponential(2.s(), 6), || deliver(&event)).await?;'],
        ['+', 53, 'metrics::counter!("webhook.retries").increment(attempts);'],
      ],
    },
    check: ['cargo test webhooks', '23 passed; 0 failed'],
    pr: 'https://github.com/halden/payments-api/pull/94',
    done: 'Failed webhooks are retried six times over about two minutes, each with the same idempotency key, then parked for a look.',
  },
};

/** Paths shown as the agent writes them: home as `~`. */
const tilde = (path: string) => path.replace(/^\/Users\/[^/]+/, '~');

/** A member's session on a task: it claims the task, works, opens a pull request and moves the task to review. */
function memberWork(projectId: string, memberId: string, taskId: string, folder: string): Step[] {
  const task = demoAgents.task(projectId, taskId);
  if (!task) return [];
  const who = demoAgents.name(projectId, memberId);
  const work = WORK[task.title];
  const event = (kind: string, detail: string) => () =>
    demoAgents.event(projectId, memberId, folder, kind, detail, taskId);
  const steps: Step[] = [
    { text: welcome(tilde(folder)), wait: 400, act: event('started', who) },
    { text: `${bold('>')} `, wait: 300 },
    { text: task.title, wait: 700, typed: true },
    { text: nl, wait: 600 },
    {
      text: `${nl}${tool('ava-board - claim_task', `task: "${task.key}"`)}${result(`${task.key} is yours, moved to In progress`)}`,
      wait: 1400,
      act: () => {
        demoAgents.update(projectId, taskId, { status: 'inProgress' }, who);
        event('claimed', task.title)();
      },
    },
  ];
  if (!work) {
    steps.push(
      { text: say('I’ll read the project’s notes first.'), wait: 600 },
      { text: tool('Read', 'AGENTS.md') + result('Read 64 lines'), wait: 700, act: event('reading', 'AGENTS.md') },
    );
    return steps;
  }
  steps.push({ text: say(work.intro), wait: 1200 });
  for (const [path, lines] of work.reads) {
    steps.push({ text: tool('Read', path) + result(`Read ${lines} lines`), wait: 1100, act: event('reading', path) });
  }
  const diff = work.edit.diff
    .map(([sign, line, code]) => {
      const text = `${sign}  ${code}`.padEnd(60);
      let shown = text;
      if (sign === '+') shown = added(text);
      else if (sign === '-') shown = removed(text);
      return `      ${dim(String(line).padStart(3))} ${shown}${nl}`;
    })
    .join('');
  steps.push(
    {
      text:
        tool('Update', work.edit.path) +
        result(`Updated with ${green(`${work.edit.added} additions`)} and ${red(`${work.edit.removed} removals`)}`) +
        diff,
      wait: 3000,
      act: event('editing', work.edit.path),
    },
    {
      text: `${nl}${tool('Bash', work.check[0])}${result(`${green('✓')} ${work.check[1]} ${dim('(2.4s)')}`)}`,
      wait: 2600,
      act: event('testing', work.check[0]),
    },
    {
      text: `${tool('Bash', work.ship ?? 'gh pr create --fill --base main')}${result(work.pr)}`,
      wait: 1600,
      act: () => {
        demoAgents.update(projectId, taskId, { pullRequest: work.pr }, who);
        event('deploying', 'gh pr create')();
      },
    },
    {
      text: `${tool('ava-board - update_task', `task: "${task.key}", status: "inReview"`)}${result(`Moved ${task.key} to In review`)}`,
      wait: 900,
      act: () => {
        demoAgents.update(projectId, taskId, { status: 'inReview' }, who);
        event('idle', 'Waiting for review')();
      },
    },
    { text: say(work.done), wait: 400 },
    { text: `${bold('>')} `, wait: 0 },
  );
  return steps;
}

/** The orchestrator's answer to a request: it reads the board and the team, then starts a member on each ready task. */
function orchestration(projectId: string): Step[] {
  const plan: [memberId: string, taskId: string][] =
    projectId === 'sample-checkout'
      ? [
          ['m-dev', 't4'],
          ['m-pay', 't17'],
          ['m-qa', 't16'],
        ]
      : [];
  const key = (taskId: string) => demoAgents.task(projectId, taskId)?.key ?? taskId;
  if (plan.length === 0) {
    return [
      { text: say('I’ll look at the board first.'), wait: 700 },
      { text: tool('ava-board - list_tasks', 'status: "todo"') + result('Nothing is ready to start.'), wait: 700 },
      { text: say('Every open task is held or blocked: nothing to start for now.'), wait: 300 },
      { text: `${bold('>')} `, wait: 0 },
    ];
  }
  const steps: Step[] = [
    { text: say('I’ll look at the board and the team first.'), wait: 800 },
    {
      text:
        tool('ava-board - list_tasks', 'status: "todo", version: "2.5.0"') +
        result(`5 tasks: ${['t4', 't16', 't17', 't8', 't9'].map(key).join(', ')}`),
      wait: 800,
    },
    {
      text:
        tool('ava-orchestrator - list_team', '') + result('Developer, Code Reviewer, QA Engineer, Payments Specialist'),
      wait: 900,
    },
    {
      text: say(
        `Three are ready and nobody holds them. ${key('t8')} waits for ${key('t2')}, ${key('t9')} is your decision. Starting a member on each of the three, in its own worktree:`,
      ),
      wait: 900,
    },
  ];
  for (const [memberId, taskId] of plan) {
    steps.push({
      text:
        tool(
          'ava-orchestrator - start_member',
          `member: "${demoAgents.name(projectId, memberId)}", task: "${key(taskId)}"`,
        ) + result(`Started on “${demoAgents.task(projectId, taskId)?.title ?? taskId}”`),
      wait: 1100,
      act: () => demoAgents.start(projectId, memberId, taskId),
    });
  }
  steps.push(
    {
      text:
        tool('ava-orchestrator - send_message', 'to: "Code Reviewer", kind: "handoff"') +
        result(`Sent: “Three pull requests are coming: ${key('t17')} first, it touches money.”`),
      wait: 900,
    },
    {
      text: say(
        `Three members are at work, each on its own branch. I’ll review their pull requests as they come in, and start ${key('t8')} once ${key('t2')} is merged.`,
      ),
      wait: 300,
    },
    { text: `${bold('>')} `, wait: 0 },
  );
  return steps;
}

/** Where a demo terminal runs, to pick what it plays. */
export type DemoContext = {
  projectId: string;
  /** The team member the agent runs as (`orchestrator` for the project's orchestrator). */
  member: string | null;
  command: string[] | null;
  /** The folder it runs in. */
  folder: string | null;
};

export type DemoTerminal = {
  stop: () => void;
  /** What is typed into the terminal: the orchestrator takes requests, the others ignore it. */
  input: (data: string) => void;
};

/** Plays the session for this agent (or a shell prompt) into the terminal. */
export function playDemoTerminal(
  write: (text: string) => void,
  agent: string | null,
  context: DemoContext | null = null,
): DemoTerminal {
  const timers: number[] = [];
  let spinner = 0;
  /** Plays steps from now on; returns when the last one is written. */
  const play = (steps: Step[], from = 0): number => {
    let at = from;
    for (const step of steps) {
      if (step.typed) {
        for (const char of step.text) {
          timers.push(window.setTimeout(() => write(char), at));
          at += 28;
        }
      } else {
        const { text, act } = step;
        timers.push(
          window.setTimeout(() => {
            write(text);
            act?.();
          }, at),
        );
      }
      at += step.wait;
    }
    return at;
  };
  const stop = () => {
    for (const timer of timers) window.clearTimeout(timer);
    window.clearInterval(spinner);
  };
  const shell: Step[] = [{ text: `${green('jules@halden')} ${dim('~/dev/halden-store')} ${bold('%')} `, wait: 0 }];
  const ignore = () => {};

  // The project's orchestrator: its welcome, then a prompt that takes a request.
  if (context?.member === 'orchestrator' && agent === 'claude') {
    play([
      { text: welcome(tilde(context.folder ?? '~')), wait: 300 },
      { text: `${dim('Orchestrator of this project: give it work, it gives the team tasks.')}${nl}${nl}`, wait: 300 },
      { text: `${bold('>')} `, wait: 0 },
    ]);
    let typed = '';
    let busy = false;
    return {
      stop,
      input: (data) => {
        if (busy) return;
        for (const char of data) {
          if (char === '\r') {
            if (!typed.trim()) continue;
            busy = true;
            typed = '';
            write(nl);
            const end = play(orchestration(context.projectId), 300);
            timers.push(window.setTimeout(() => (busy = false), end));
            return;
          }
          if (char === '\x7f') {
            if (typed) write('\b \b');
            typed = typed.slice(0, -1);
          } else if (char >= ' ') {
            typed += char;
            write(char);
          }
        }
      },
    };
  }

  // A member started on a task: the prompt AVA gives it names the task.
  const task = /This is task (\S+) on the board/.exec(context?.command?.join(' ') ?? '')?.[1];
  if (context?.member && task && agent === 'claude') {
    const end = play(memberWork(context.projectId, context.member, task, context.folder ?? '~'));
    // Its session reads Working between steps too, as Claude Code's spinner keeps a real one: nothing drawn.
    spinner = window.setInterval(() => write(''), 1000);
    timers.push(window.setTimeout(() => window.clearInterval(spinner), end));
    return { stop, input: ignore };
  }

  const steps = { claude, codex }[agent ?? ''] ?? shell;
  const at = play(steps, 300);
  if (steps === claude) {
    timers.push(
      window.setTimeout(() => {
        let frame = 0;
        write(spinning(frame));
        spinner = window.setInterval(() => write(spinning(++frame)), 125);
      }, at),
    );
  }
  return { stop, input: ignore };
}
