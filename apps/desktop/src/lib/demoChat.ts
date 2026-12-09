/*
 * What a chat shows in `pnpm dev:web`, where there is no agent: a recorded conversation played back, so the Code tab
 * looks as it does in the app (screenshots, the website's GIFs). Never used in the app itself.
 */

import type { ChatEvent } from './api';

export type DemoChat = {
  stop: () => void;
  /** The click on the permission card. */
  answer: (request: string, allow: boolean) => void;
  /** Something typed in the composer: answered with a short reply. */
  send: (text: string) => void;
  interrupt: () => void;
};

const ASK =
  'The invoice totals are one cent off when a coupon applies. Fix the rounding in the billing service, then run its tests.';

const reply = (agent: string) => (agent === 'codex' ? 'gpt-5-codex' : 'claude-sonnet-4-5');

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
  }

  emit({ type: 'ready', conversation: 'demo-conversation', model: reply(agent) });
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
    send: (text) => {
      interrupted = false;
      emit({ type: 'user', text });
      void (async () => {
        await pause(500);
        if (stopped) return;
        await say(emit, 'This is the demo: no agent is behind this chat.', pause, () => !stopped);
        emit({ type: 'turnEnd', cost: 0.01 });
      })();
    },
    interrupt: () => {
      interrupted = true;
      waiting?.(false);
      emit({ type: 'turnEnd' });
    },
  };
}
