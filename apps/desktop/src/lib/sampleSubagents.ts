import type { SessionSubagents, Subagent, SubagentStep } from './api';
import { SESSIONS } from './sampleData';

/*
 * Subagents for `pnpm dev:web`: Claude Code in Halden Store's Stripe Elements session sent three to work beside it,
 * one exploring the checkout (done), one running the e2e suite in the background (still running), one that failed to
 * find the Radar rules; Codex in Partial refunds spawned one, done.
 */

const minute = 60_000;
const store = `${SESSIONS}/halden-store`;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function step(kind: SubagentStep['kind'], text: string, minutesAgo: number, tool: string | null = null): SubagentStep {
  return { kind, text, tool, at: ago(minutesAgo * minute) };
}

function subagent(fields: Partial<Subagent> & Pick<Subagent, 'id' | 'description' | 'status' | 'last'>): Subagent {
  return {
    agentType: 'general-purpose',
    model: 'claude-opus-5-5',
    background: false,
    startedAt: null,
    endedAt: null,
    durationMs: null,
    tokens: null,
    toolUses: null,
    ...fields,
  };
}

/** The running one's steps, as they arrive: the demo plays one more every few seconds. */
const E2E_STEPS: SubagentStep[] = [
  step(
    'prompt',
    'Run the checkout e2e suite on Safari and Chrome and report which specs fail, with the first error of each.',
    9,
  ),
  step('tool', 'pnpm --filter storefront test:e2e --project=webkit', 8, 'Bash'),
  step(
    'text',
    '7 of 9 specs pass on WebKit. `3ds-challenge.spec.ts` and `saved-card.spec.ts` time out waiting for the 3-D Secure frame.',
    6,
  ),
  step('tool', 'apps/storefront/e2e/3ds-challenge.spec.ts', 5, 'Read'),
  step('tool', 'frameLocator\\(.*stripe', 4, 'Grep'),
  step('tool', 'pnpm --filter storefront test:e2e --project=chromium', 2, 'Bash'),
];

/** More of what the running subagent does, appended over time in the demo. */
export const SAMPLE_E2E_MORE: SubagentStep[] = [
  step(
    'text',
    'Chromium: 9 of 9 pass. The WebKit failures are the iframe name: Safari gets `__privateStripeFrame5`, the spec waits for `…Frame3`.',
    0,
  ),
  step('tool', 'apps/storefront/e2e/helpers/stripe.ts', 0, 'Edit'),
  step('tool', 'pnpm --filter storefront test:e2e --project=webkit 3ds', 0, 'Bash'),
];

/** By session folder. */
export const sampleSubagents: Record<string, SessionSubagents> = {
  [`${store}/stripe-elements`]: {
    agent: 'claude',
    conversation: '6b1f0c52-8f43-4d2e-9a51-3c7e2d8b1f07',
    subagents: [
      subagent({
        id: 'a41d27c09e3b5f8a2',
        description: 'Map the checkout flow',
        agentType: 'Explore',
        model: 'claude-haiku-5-5',
        status: 'done',
        startedAt: ago(14 * minute),
        endedAt: ago(13 * minute),
        durationMs: 52_000,
        tokens: 18_240,
        toolUses: 11,
        last: [
          step('prompt', 'Find where the card input is mounted and every place that reads its value.', 14),
          step('tool', 'CardElement|useElements', 14, 'Grep'),
          step('tool', 'apps/storefront/src/checkout/PaymentStep.tsx', 14, 'Read'),
          step('tool', 'apps/storefront/src/checkout/usePlaceOrder.ts', 13, 'Read'),
          step(
            'text',
            'The card input lives in `PaymentStep.tsx` (line 48); `usePlaceOrder` calls `confirmCardPayment` with it. Two tests mock `CardElement` directly.',
            13,
          ),
        ],
      }),
      subagent({
        id: 'a9c3e5b17d20f4c68',
        description: 'Run the e2e suite',
        background: true,
        status: 'running',
        startedAt: ago(9 * minute),
        tokens: 41_730,
        toolUses: 4,
        last: E2E_STEPS,
      }),
      subagent({
        id: 'a2f8b0d64c1e93a75',
        description: 'Find the Radar rules',
        background: true,
        status: 'failed',
        startedAt: ago(7 * minute),
        endedAt: ago(5 * minute),
        durationMs: 118_000,
        tokens: 9_410,
        toolUses: 6,
        last: [
          step('prompt', 'List the Stripe Radar rules the test account uses, so the e2e cards are not blocked.', 7),
          step('tool', 'stripe radar value_lists list', 6, 'Bash'),
          step(
            'text',
            'The Stripe CLI is not signed in in this worktree (`stripe login` needed). I could not read the rules.',
            5,
          ),
        ],
      }),
    ],
  },
  [`${store}/partial-refunds`]: {
    agent: 'codex',
    conversation: '01a26ae1-85c2-7981-b581-bf0f0911f1d6',
    subagents: [
      subagent({
        id: '01a26ae2-11f0-7c3d-9e08-4b2a6f1d0c55',
        description: 'Zeno (/root/webhooks)',
        agentType: null,
        model: null,
        background: true,
        status: 'done',
        startedAt: ago(40 * minute),
        endedAt: ago(31 * minute),
        tokens: 27_300,
        toolUses: 8,
        last: [
          step('prompt', 'Check that a duplicate charge.refunded event is ignored once the refund is recorded.', 40),
          step('tool', 'pnpm --filter api test refunds', 36, 'shell'),
          step(
            'text',
            'The handler now looks the event id up before applying it; the duplicate-event test passes.',
            31,
          ),
        ],
      }),
    ],
  },
};
