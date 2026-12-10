/*
 * What a chat shows in `pnpm dev:web`, where there is no agent: a recorded conversation played back, so the Code tab
 * looks as it does in the app (screenshots, the website's GIFs). Never used in the app itself.
 */

import type { ChatEvent, ChatModel, SlashCommand } from './api';

export type DemoChat = {
  stop: () => void;
  /** The click on the permission card. */
  answer: (request: string, allow: boolean) => void;
  /** Something typed in the composer, with its files: answered with a short reply. */
  send: (text: string, attachments?: string[]) => void;
  interrupt: () => void;
};

const ASK =
  'The invoice totals are one cent off when a coupon applies. Fix the rounding in the billing service, then run its tests.';

const reply = (agent: string) => (agent === 'codex' ? 'gpt-5.2-codex' : 'claude-opus-5-5');

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** The models each agent offers, as its CLI lists them. */
const MODELS: Record<string, ChatModel[]> = {
  claude: [
    {
      value: 'default',
      name: 'Default (recommended)',
      description: 'Opus 5.5 · Best for everyday, complex tasks',
      efforts: EFFORTS,
      resolved: 'claude-opus-5-5',
    },
    {
      value: 'opus',
      name: 'Opus 5.5',
      description: 'For complex work and everyday tasks',
      efforts: EFFORTS,
      resolved: 'claude-opus-5-5',
    },
    {
      value: 'sonnet',
      name: 'Sonnet 5.5',
      description: 'Most efficient for simpler tasks',
      efforts: EFFORTS,
      resolved: 'claude-sonnet-5-5',
    },
    {
      value: 'haiku',
      name: 'Haiku 5.5',
      description: 'Fastest for quick answers',
      efforts: EFFORTS,
      resolved: 'claude-haiku-5-5',
    },
  ],
  codex: [
    {
      value: 'gpt-5.2-codex',
      name: 'GPT-5.2 Codex',
      description: 'Optimized for coding in Codex',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      resolved: 'gpt-5.2-codex',
    },
    {
      value: 'gpt-5.2',
      name: 'GPT-5.2',
      description: 'For broad knowledge and reasoning',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium',
      resolved: 'gpt-5.2',
    },
  ],
};

const command = (name: string, description: string, source = '', hint = ''): SlashCommand => ({
  name,
  description,
  source,
  hint,
});

/** What the composer offers after `/`, as each agent lists it. */
const COMMANDS: Record<string, SlashCommand[]> = {
  claude: [
    command('compact', 'Free up context by summarizing the conversation so far', '', '<optional instructions>'),
    command('context', 'Show current context usage'),
    command('init', 'Initialize a new CLAUDE.md file with codebase documentation'),
    command('review', 'Review a pull request', '', '<pr number>'),
    command('security-review', 'Complete a security review of the pending changes on the current branch'),
    command('release-notes', 'Draft release notes from the commits since the last tag', 'project'),
    command('migrate-db', 'Write and check a Prisma migration for the billing schema', 'project', '<name>'),
    command('gitmoji', 'Create git commits using the gitmoji convention', 'user'),
    command('ava-board', "Keep the project's task board in AVA Code in step with the work", 'user'),
    command('code-review', 'Review the current diff for correctness bugs', '', '[low|medium|high]'),
  ],
  codex: [
    command('init', 'Create an AGENTS.md file with instructions for Codex', 'built-in'),
    command('compact', 'Summarize the conversation to free up context', 'built-in'),
    command('review', 'Review the uncommitted changes', 'built-in'),
    {
      ...command('prompts:changelog', 'Write the changelog entry for this branch', 'prompt'),
      insert: 'Write the changelog entry for this branch, in the style of CHANGELOG.md.',
    },
    { ...command('gitmoji', 'Create git commits using the gitmoji convention', 'skill'), insert: '$gitmoji ' },
  ],
};

/**
 * The reply to anything typed in the demo: every Markdown construct a chat shows (headings, a table with short and
 * long columns, lists nested and checked, code, a quote, an image, a rule, a long URL), in a believable answer.
 */
const SUMMARY = `## Billing rounding: what changed

The invoice total is now rounded **once**, from the exact sum, instead of line by line. See \`roundTotal()\` in [invoice.ts](apps/api/src/billing/invoice.ts) and the [Stripe guide on rounding](https://docs.stripe.com/invoicing/rounding).

| PR | Title | Status | Commits | Checks |
| --- | --- | :---: | ---: | --- |
| #465 | Round invoice totals once, after coupons | Open | 3 | 14 passed, 0 failed |
| #462 | Coupons: percentage discounts on bundles | Merged | 7 | 14 passed |
| #458 | Show the coupon line on the PDF invoice, under the subtotal, with the code the customer typed | Draft | 12 | 2 failing: \`pdf-snapshot\`, \`e2e-checkout\` |

### Steps

1. Found where each line was rounded:
   - \`invoice.ts\` rounded after the discount
   - \`coupons.ts\` rounded the discount itself
     - and again in \`applyCoupon()\`
2. Moved the rounding to the total
3. Added a test for the one-cent case

### Before you merge

- [x] Tests of \`@halden/billing\` pass
- [x] The coupon case is covered
- [ ] Check last month's invoices with \`pnpm billing:replay --month 2026-11\`

\`\`\`ts
export function roundTotal(lines: InvoiceLine[], discount: number): number {
  const exact = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  return Math.round(exact * (1 - discount)); // cents, once
}
\`\`\`

\`\`\`
 ✓ src/billing/invoice.test.ts (15 tests) 41ms
\`\`\`

> Rounding per line is what most of our invoices did since the coupon work in October: about 1 in 40 invoices with a coupon is one cent off.

![Invoice totals before and after](docs/billing/rounding.png)

---

#### Notes

Some *emphasis*, ~~the old approach~~, and \`inline code\`. The replay script reads https://api.halden.example/v2/billing/invoices?month=2026-11&status=paid&include=lines,coupons,customer&per_page=500 and a long identifier like \`HALDEN_BILLING_ROUNDING_STRATEGY_PER_INVOICE_TOTAL_SINCE_2026_12\` wraps instead of widening the chat.`;

/** Streams `text` as deltas of a few words, then the whole message. */
async function say(
  emit: (e: ChatEvent) => void,
  text: string,
  pause: (ms: number) => Promise<void>,
  alive: () => boolean,
) {
  const words = text.split(/(?<= )/);
  for (let i = 0; i < words.length; i += 3) {
    if (!alive()) return;
    emit({ type: 'delta', text: words.slice(i, i + 3).join('') });
    await pause(70);
  }
  if (alive()) emit({ type: 'message', text });
}

export function playDemoChat(agent: string, emit: (event: ChatEvent) => void): DemoChat {
  let stopped = false;
  let interrupted = false;
  let waiting: ((allow: boolean) => void) | null = null;
  const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
  const alive = () => !stopped && !interrupted;
  const live = () => !stopped;

  async function tool(id: string, name: string, summary: string, output: string, ms = 600) {
    emit({ type: 'tool', id, name, summary, status: 'running' });
    await pause(ms);
    if (alive()) emit({ type: 'tool', id, name: '', summary: '', status: 'done', output });
  }

  async function turn() {
    emit({ type: 'user', text: ASK });
    await pause(500);
    if (!alive()) return;
    await say(
      emit,
      "I'll start with where the invoice total is computed, then look at how coupons are applied.",
      pause,
      alive,
    );
    await tool('t1', 'Read', 'apps/api/src/billing/invoice.ts', 'Read 96 lines');
    await tool(
      't2',
      'Grep',
      'Math.round',
      'apps/api/src/billing/invoice.ts:41:  const line = Math.round(item.price * item.quantity * (1 - discount));\napps/api/src/billing/coupons.ts:18:  return Math.round(subtotal * rate);',
    );
    if (!alive()) return;
    await say(
      emit,
      'Found it: each line is rounded after the discount, then the lines are summed, so the cents drift. The total should be rounded once, from the exact sum. I will change that in `invoice.ts`.',
      pause,
      alive,
    );
    await tool('t3', 'Edit', 'apps/api/src/billing/invoice.ts', 'Updated with 6 additions and 4 removals', 900);
    if (!alive()) return;
    // The command waits for the click.
    emit({ type: 'permission', request: 'demo-1', tool: 'Bash', summary: 'pnpm test --filter @halden/billing' });
    const allowed = await new Promise<boolean>((resolve) => {
      waiting = resolve;
    });
    if (!alive()) return;
    emit({ type: 'answered', request: 'demo-1', allowed });
    if (allowed) {
      emit({ type: 'tool', id: 't4', name: 'Bash', summary: 'pnpm test --filter @halden/billing', status: 'running' });
      await pause(1400);
      if (!alive()) return;
      emit({
        type: 'tool',
        id: 't4',
        name: '',
        summary: '',
        status: 'done',
        output:
          ' ✓ src/billing/invoice.test.ts (14 tests)\n ✓ src/billing/coupons.test.ts (6 tests)\n\n Test Files  2 passed (2)\n      Tests  20 passed (20)',
      });
      await say(
        emit,
        'Totals are now rounded once, from the exact sum. I added a test for the coupon case that was off by a cent, and the 20 tests of the billing service pass.',
        pause,
        alive,
      );
    } else {
      await say(
        emit,
        'Understood, I did not run the tests. The change is in `invoice.ts` when you want to check it.',
        pause,
        alive,
      );
    }
    if (alive()) emit({ type: 'turnEnd', cost: 0.42 });
    if (alive()) emit({ type: 'usage', used: 61_400, window: 200_000 });
  }

  emit({ type: 'ready', conversation: 'demo-conversation', model: reply(agent) });
  emit({ type: 'commands', commands: COMMANDS[agent] ?? COMMANDS.claude ?? [] });
  emit({
    type: 'models',
    models: MODELS[agent] ?? MODELS.claude ?? [],
    mode: agent === 'codex' ? null : 'acceptEdits',
    effort: agent === 'codex' ? 'medium' : 'high',
  });
  void pause(600).then(() => (stopped ? undefined : turn()));

  return {
    stop: () => {
      stopped = true;
      waiting?.(false);
    },
    answer: (_request, allow) => {
      const resolve = waiting;
      waiting = null;
      resolve?.(allow);
    },
    send: (text, attachments) => {
      interrupted = false;
      emit({ type: 'user', text, attachments });
      void (async () => {
        await pause(500);
        if (stopped) return;
        emit({
          type: 'thinking',
          text: 'The user wants a summary of the billing change. I should list the PRs touching billing, the steps, what is left to check, and show the new function.',
        });
        emit({
          type: 'tool',
          id: 's1',
          name: 'Bash',
          summary: 'gh pr list --label billing',
          status: 'running',
          input: '{\n  "command": "gh pr list --label billing",\n  "description": "List the billing pull requests"\n}',
        });
        await pause(700);
        if (!live()) return;
        emit({
          type: 'tool',
          id: 's1',
          name: '',
          summary: '',
          status: 'done',
          output:
            '465\tRound invoice totals once, after coupons\tOPEN\n462\tCoupons: percentage discounts on bundles\tMERGED\n458\tShow the coupon line on the PDF invoice\tDRAFT',
        });
        await say(emit, SUMMARY, pause, live);
        emit({ type: 'turnEnd', cost: 0.06 });
        emit({ type: 'usage', used: 74_900, window: 200_000 });
      })();
    },
    interrupt: () => {
      interrupted = true;
      waiting?.(false);
      emit({ type: 'turnEnd' });
    },
  };
}
