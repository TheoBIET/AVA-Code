import type { Delegation, DelegationCheck, DelegationReview } from './api';
import { SESSIONS } from './sampleData';

/*
 * Halden Store's delegations for `pnpm dev:web`: the Claude Code session on the Stripe Elements epic leads three
 * children, one done and reviewed by Codex, one at work, one that failed its DONE MEANS; older ones fill the numbers.
 */

const minute = 60_000;
const hour = 60 * minute;
const store = `${SESSIONS}/halden-store`;

function delegation(fields: Partial<Delegation> & Pick<Delegation, 'id' | 'title' | 'brief' | 'status'>): Delegation {
  return {
    projectId: 'sample-checkout',
    prompt: fields.title,
    lead: 'agent',
    leadName: 'Claude Code',
    leadAgent: 'claude',
    leadBranch: 'stripe-elements',
    parentId: null,
    taskId: null,
    target: 'claude',
    agent: 'claude',
    model: null,
    memberId: null,
    mode: 'headless',
    access: 'full',
    base: 'stripe-elements',
    baseCommit: '4f1c2a9e7b3d',
    branch: null,
    path: null,
    runIds: [],
    reason: null,
    createdAt: Date.now() - hour,
    startedAt: Date.now() - hour,
    endedAt: null,
    pausedAt: null,
    check: null,
    reviews: [],
    handoffs: 1,
    rounds: 0,
    overlaps: [],
    result: null,
    timeoutMinutes: null,
    ...fields,
  };
}

const check = (fields: Partial<DelegationCheck>): DelegationCheck => ({
  changed: [],
  outside: [],
  forbidden: [],
  code: 0,
  tail: '',
  seconds: 0,
  passed: true,
  at: Date.now(),
  ...fields,
});

const review = (fields: Partial<DelegationReview> & Pick<DelegationReview, 'agent' | 'verdict'>): DelegationReview => ({
  runId: crypto.randomUUID(),
  summary: '',
  round: 1,
  at: Date.now(),
  ...fields,
});

/** Halden Store's delegations, newest first. */
export function sampleDelegations(): Delegation[] {
  const now = Date.now();
  const walletsOwns = ['src/checkout/wallets/**', 'src/checkout/PaymentStep.tsx'];
  return [
    delegation({
      id: 'dlg-errors-7c1e',
      title: 'Payment error messages',
      prompt:
        'Map the Stripe decline codes we get back (`card_declined`, `insufficient_funds`, `expired_card`, `incorrect_cvc`) to the copy in the design doc, shown under the Payment Element. Keep the generic message for anything else.',
      target: 'codex',
      agent: 'codex',
      branch: 'payment-error-messages',
      path: `${store}/payment-error-messages`,
      brief: {
        owns: ['src/checkout/errors/**', 'src/checkout/PaymentStep.tsx'],
        mustNotTouch: ['src/checkout/wallets/**', 'payments-api/**'],
        doneMeans: 'pnpm test checkout',
        returnsTo: 'lead',
      },
      status: 'failed',
      reason: 'DONE MEANS exited 1.',
      createdAt: now - 52 * minute,
      startedAt: now - 52 * minute,
      endedAt: now - 31 * minute,
      overlaps: [
        {
          delegationId: 'dlg-wallets-2b9f',
          title: 'Wallet buttons',
          pairs: ['src/checkout/PaymentStep.tsx ↔ src/checkout/PaymentStep.tsx'],
        },
      ],
      check: check({
        changed: [
          'src/checkout/PaymentStep.tsx',
          'src/checkout/errors/declines.ts',
          'src/checkout/errors/declines.test.ts',
        ],
        code: 1,
        passed: false,
        seconds: 38,
        tail: [
          ' ✓ src/checkout/errors/declines.test.ts (6 tests) 14ms',
          ' ❯ src/checkout/PaymentStep.test.tsx (9 tests | 1 failed) 212ms',
          '   × shows the decline message under the Payment Element',
          '     → Unable to find an element with the text: Your card has insufficient funds.',
          '',
          ' Test Files  1 failed | 11 passed (12)',
          '      Tests  1 failed | 87 passed (88)',
          '   Duration  3.41s',
        ].join('\n'),
      }),
      result:
        'Added `src/checkout/errors/declines.ts` with the four decline codes and their copy, and wired it into `PaymentStep`. The PaymentStep test still looks for the old copy: I left it, it is outside my brief.',
    }),
    delegation({
      id: 'dlg-wallets-2b9f',
      title: 'Wallet buttons',
      prompt:
        'Show Apple Pay and Google Pay as Express Checkout buttons above the Payment Element, only when the browser supports them. Same height as our primary button.',
      target: 'claude:sonnet',
      model: 'sonnet',
      branch: 'wallet-buttons',
      path: `${store}/wallet-buttons`,
      brief: {
        owns: walletsOwns,
        mustNotTouch: ['src/checkout/errors/**'],
        doneMeans: 'pnpm test checkout/wallets && pnpm check-types',
        returnsTo: 'lead',
      },
      status: 'running',
      createdAt: now - 14 * minute,
      startedAt: now - 13 * minute,
    }),
    delegation({
      id: 'dlg-3ds-91aa',
      title: '3-D Secure challenge',
      prompt:
        'Handle `requires_action` after confirming the Payment Intent: open the 3-D Secure challenge with `handleNextAction`, and come back to the order page on success. Test the success, the failure and the cancelled challenge.',
      target: 'codex:gpt-5.5',
      agent: 'codex',
      model: 'gpt-5.5',
      branch: '3-d-secure-challenge',
      path: `${store}/3-d-secure-challenge`,
      taskId: 't1c',
      brief: {
        owns: ['src/checkout/3ds/**', 'src/checkout/confirm.ts'],
        mustNotTouch: ['src/checkout/wallets/**', 'src/checkout/errors/**'],
        doneMeans: 'pnpm test checkout/3ds',
        returnsTo: 'lead',
      },
      status: 'passed',
      createdAt: now - 2 * hour,
      startedAt: now - 2 * hour,
      endedAt: now - hour - 18 * minute,
      check: check({
        changed: [
          'src/checkout/3ds/challenge.ts',
          'src/checkout/3ds/challenge.test.ts',
          'src/checkout/3ds/index.ts',
          'src/checkout/confirm.ts',
        ],
        seconds: 48,
        tail: ' ✓ src/checkout/3ds/challenge.test.ts (7 tests) 31ms\n\n Test Files  1 passed (1)\n      Tests  7 passed (7)',
      }),
      reviews: [
        review({
          agent: 'claude',
          verdict: 'approve',
          summary:
            '- `confirm.ts:41`: the cancelled challenge returns to the payment step with the intent kept, as asked.\n- `challenge.test.ts`: covers success, failure and cancel; nothing missing.\n- Nit: `handleNextAction` errors are logged twice (`challenge.ts:27` and `confirm.ts:58`).\n\nVERDICT: approve',
        }),
      ],
      result:
        'The challenge opens with `handleNextAction` when the intent `requires_action`; success goes to the order page, failure and cancel back to the payment step with a message. 7 tests.',
    }),
    // Older ones, merged and gone: the numbers.
    ...(
      [
        ['Order summary totals', 'passed', 26, 11],
        ['Coupon field validation', 'passed', 30, 7],
        ['Receipt email template', 'failed', 49, 22],
        ['Currency formatting', 'passed', 70, 9],
        ['Cart badge count', 'cancelled', 75, 3],
      ] as const
    ).map(([title, status, hoursAgo, minutes], i) =>
      delegation({
        id: `dlg-old-${i}`,
        title,
        brief: { owns: ['src/checkout/**'], mustNotTouch: [], doneMeans: 'pnpm test checkout', returnsTo: 'lead' },
        lead: 'lead',
        leadName: 'Lead',
        leadBranch: null,
        target: i % 2 ? 'claude' : 'codex',
        agent: i % 2 ? 'claude' : 'codex',
        status,
        createdAt: now - hoursAgo * hour,
        startedAt: now - hoursAgo * hour,
        endedAt: now - hoursAgo * hour + minutes * minute,
      }),
    ),
  ];
}
