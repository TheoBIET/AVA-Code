// The demo's git history (`pnpm dev:web`): Halden's store on its stripe-elements branch, main moving on with a tax fix
// merged and a release, the files' staged texts (so the gutter has hunks to show) and a merge conflict's three sides.

import type { LineChange, MergeSides, ScmBlame, ScmChange, ScmCommit, ScmRef } from './api';
import { resolveAll } from './conflicts';
import { sampleTexts } from './sampleData';

const PEOPLE = {
  mara: ['Mara Lindqvist', 'mara@halden.dev'],
  kai: ['Kai Okafor', 'kai@halden.dev'],
  tomasz: ['Tomasz Wróbel', 'tomasz@halden.dev'],
  ines: ['Inès Laurent', 'ines@halden.dev'],
  jules: ['Jules Martin', 'jules@halden.dev'],
} as const;

type Spec = {
  short: string;
  parents: string[];
  who: keyof typeof PEOPLE;
  /** Hours ago. */
  ago: number;
  subject: string;
  refs?: ScmRef[];
  head?: boolean;
  files: [string, string][];
};

const CHECKOUT = 'apps/web/src/checkout';

/** Newest first, children before their parents: the order `git log --topo-order` gives. */
const SPECS: Spec[] = [
  {
    short: 'c41e9a7',
    parents: ['5b0d3f2'],
    who: 'kai',
    ago: 3,
    subject: '✨ checkout: Payment Element with deferred intents',
    refs: [{ name: 'stripe-elements', kind: 'local' }],
    head: true,
    files: [
      [`${CHECKOUT}/stripe.ts`, 'M'],
      [`${CHECKOUT}/CheckoutForm.tsx`, 'M'],
    ],
  },
  {
    short: 'e7a2c90',
    parents: ['91f4b6d'],
    who: 'jules',
    ago: 9,
    subject: '🔖 release 2.4.0',
    refs: [
      { name: 'main', kind: 'local' },
      { name: 'origin/main', kind: 'remote' },
      { name: 'v2.4.0', kind: 'tag' },
    ],
    files: [
      ['package.json', 'M'],
      ['CHANGELOG.md', 'M'],
    ],
  },
  {
    short: '5b0d3f2',
    parents: ['2c8e7a4', '3d9a1e5'],
    who: 'kai',
    ago: 20,
    subject: "🔀 Merge branch 'main' into stripe-elements",
    refs: [{ name: 'origin/stripe-elements', kind: 'remote' }],
    files: [['packages/checkout/src/tax.ts', 'M']],
  },
  {
    short: '91f4b6d',
    parents: ['3d9a1e5', 'a6c3f08'],
    who: 'tomasz',
    ago: 22,
    subject: '🔀 Merge pull request #212 from halden/fix/tax',
    files: [['packages/checkout/src/tax.ts', 'M']],
  },
  {
    short: 'a6c3f08',
    parents: ['f02b7d9'],
    who: 'tomasz',
    ago: 26,
    subject: '🐛 tax: round VAT per line, not per order',
    refs: [{ name: 'origin/fix/tax', kind: 'remote' }],
    files: [['packages/checkout/src/tax.ts', 'M']],
  },
  {
    short: 'f02b7d9',
    parents: ['3d9a1e5'],
    who: 'tomasz',
    ago: 30,
    subject: '✅ tax: cases for mixed-rate carts',
    files: [['packages/checkout/src/tax.test.ts', 'A']],
  },
  {
    short: '2c8e7a4',
    parents: ['7e5d2b1'],
    who: 'mara',
    ago: 34,
    subject: '♻️ checkout: confirmPayment returns a result, not throws',
    files: [
      [`${CHECKOUT}/pay.ts`, 'M'],
      [`${CHECKOUT}/CheckoutForm.tsx`, 'M'],
    ],
  },
  {
    short: '3d9a1e5',
    parents: ['8f3c2d1'],
    who: 'jules',
    ago: 50,
    subject: '⬆️ deps: @stripe/stripe-js 5.2',
    files: [
      ['apps/web/package.json', 'M'],
      ['pnpm-lock.yaml', 'M'],
      [`${CHECKOUT}/stripe.ts`, 'M'],
    ],
  },
  {
    short: '7e5d2b1',
    parents: ['b4a9c63'],
    who: 'mara',
    ago: 54,
    subject: '✨ checkout: coupon field in the payment step',
    files: [
      [`${CHECKOUT}/CouponField.tsx`, 'A'],
      [`${CHECKOUT}/CheckoutForm.tsx`, 'M'],
      [`${CHECKOUT}/pay.ts`, 'M'],
    ],
  },
  {
    short: 'b4a9c63',
    parents: ['8f3c2d1'],
    who: 'kai',
    ago: 76,
    subject: '🚧 checkout: Stripe Elements behind a flag',
    files: [
      [`${CHECKOUT}/stripe.ts`, 'A'],
      [`${CHECKOUT}/CheckoutForm.tsx`, 'M'],
      [`${CHECKOUT}/pay.ts`, 'M'],
    ],
  },
  {
    short: '8f3c2d1',
    parents: ['0e6b4a2'],
    who: 'ines',
    ago: 98,
    subject: '💄 storefront: product grid spacing',
    files: [
      ['apps/web/src/catalog/ProductGrid.tsx', 'M'],
      ['packages/ui/src/button.tsx', 'M'],
    ],
  },
  {
    short: '0e6b4a2',
    parents: ['d1f8e35'],
    who: 'mara',
    ago: 120,
    subject: '🐛 cart: keep quantities on reload',
    files: [
      ['apps/web/src/cart/useCart.ts', 'M'],
      [`${CHECKOUT}/pay.ts`, 'M'],
    ],
  },
  {
    short: 'd1f8e35',
    parents: ['6a2c9f0'],
    who: 'jules',
    ago: 170,
    subject: '🔖 release 2.3.0',
    refs: [{ name: 'v2.3.0', kind: 'tag' }],
    files: [['package.json', 'M']],
  },
  {
    short: '6a2c9f0',
    parents: ['4b7e1d8'],
    who: 'tomasz',
    ago: 200,
    subject: '✨ admin: refunds from the order page',
    files: [
      ['apps/admin/src/orders/Refund.tsx', 'A'],
      ['packages/checkout/src/refund.ts', 'A'],
    ],
  },
  {
    short: '4b7e1d8',
    parents: ['9c0a5e3'],
    who: 'ines',
    ago: 260,
    subject: '📝 docs: the checkout flow',
    files: [
      ['README.md', 'M'],
      ['docs/checkout.md', 'A'],
    ],
  },
  {
    short: '9c0a5e3',
    parents: [],
    who: 'jules',
    ago: 400,
    subject: '✨ checkout: cart, payment, confirmation',
    files: [
      [`${CHECKOUT}/pay.ts`, 'A'],
      [`${CHECKOUT}/CheckoutForm.tsx`, 'A'],
      ['README.md', 'A'],
    ],
  },
];

/** A full hash for a short one, stable across reloads. */
const full = (short: string) => `${short}${'5e1d0c3b9a8f7e6d2c4b1a09f8e7d6c5b4'.slice(0, 33)}`;

function commitOf(spec: Spec, path: string | null = null): ScmCommit {
  const [author, email] = PEOPLE[spec.who];
  return {
    hash: full(spec.short),
    short: spec.short,
    parents: spec.parents.map(full),
    author,
    email,
    time: Math.floor(Date.now() / 1000) - spec.ago * 3600,
    subject: spec.subject,
    refs: spec.refs ?? [],
    head: Boolean(spec.head),
    path,
  };
}

export function sampleGraph(): ScmCommit[] {
  return SPECS.map((spec) => commitOf(spec));
}

/** The commits that touched a file; a file the history does not name gets the store's broad strokes. */
export function sampleFileLog(path: string): ScmCommit[] {
  const touched = SPECS.filter((spec) => spec.files.some(([file]) => file === path));
  const specs = touched.length > 0 ? touched : SPECS.filter((s) => ['8f3c2d1', '4b7e1d8', '9c0a5e3'].includes(s.short));
  return specs.map((spec) => commitOf(spec, path));
}

export function sampleCommitFiles(hash: string): ScmChange[] {
  const spec = SPECS.find((s) => hash.startsWith(s.short));
  return (spec?.files ?? []).map(([path, letter]) => ({ path, letter, from: null }));
}

// The files' texts at HEAD and in the index: pay.ts and CheckoutForm.tsx have changes to stage, hunk by hunk.
const pay = sampleTexts[`${CHECKOUT}/pay.ts`] ?? '';
const form = sampleTexts[`${CHECKOUT}/CheckoutForm.tsx`] ?? '';
const HEADS: Record<string, string> = {
  [`${CHECKOUT}/pay.ts`]: pay
    .replace(
      '/** Confirms the payment intent of the cart, once per idempotency key. */',
      '/** Confirms the payment of the cart. */',
    )
    .replace("    redirect: 'if_required',\n", '')
    .replace("'The payment failed.'", "'Payment failed'")
    .replace("    headers: { 'Idempotency-Key': paymentIntent.id },\n", '')
    .replace('): Promise<Paid> {\n', '): Promise<Paid> {\n  // TODO: retry once on a network error\n'),
  [`${CHECKOUT}/CheckoutForm.tsx`]: form
    .replace("appearance: { theme: 'flat' }", "appearance: { theme: 'stripe' }")
    .replace('      <OrderSummary cart={cart} />\n', '')
    .replace(/\n\/\*\* The order beside the form[\s\S]*$/, '\n'),
};
const index = new Map<string, string>(Object.entries(HEADS));

/** The staged text the gutter compares a file with; null for a file the demo's git does not track. */
export function sampleBase(path: string): string | null {
  return index.get(path) ?? null;
}

/** A file in the index (`staged`) or at HEAD. */
export function sampleShow(path: string, staged: boolean): string {
  return (staged ? index.get(path) : HEADS[path]) ?? sampleTexts[path] ?? '';
}

/** A file as a commit left it (`hash`) or as it was before (`hash^`). */
export function sampleShowAt(path: string, rev: string, current: string): string {
  const before = rev.endsWith('^');
  const at = SPECS.findIndex((s) => rev.startsWith(s.short));
  const spec = SPECS[at];
  if (before && spec?.files.some(([file, letter]) => file === path && letter === 'A')) return '';
  const head = HEADS[path] ?? current;
  // Older versions have fewer of today's lines, as the file grew over time: each commit added a few.
  const lines = head.split('\n');
  const age = Math.max(0, at) + (before ? 1 : 0);
  return lines.filter((_, i) => i < 2 || (i * 37) % 100 >= 5 * age).join('\n');
}

/** Stages (or with `unstage`, unstages) changes of a file, as `git apply --cached` would. */
export function sampleStage(path: string, changes: LineChange[], text: string | null, unstage: boolean): string {
  const staged = (index.get(path) ?? '').split('\n');
  const other = (unstage ? (HEADS[path] ?? '') : (text ?? '')).split('\n');
  const sorted = [...changes].sort((a, b) => b.oldFrom - a.oldFrom);
  for (const c of sorted) {
    if (unstage) staged.splice(c.newFrom, c.newTo - c.newFrom, ...other.slice(c.oldFrom, c.oldTo));
    else staged.splice(c.oldFrom, c.oldTo - c.oldFrom, ...other.slice(c.newFrom, c.newTo));
  }
  const next = staged.join('\n');
  index.set(path, next);
  return next;
}

export function sampleBlame(path: string, line: number): ScmBlame | null {
  const log = sampleFileLog(path);
  const commit = log[(line * 7 + 3) % Math.min(log.length, 4)] ?? log[0];
  if (!commit) return null;
  return {
    hash: commit.hash.slice(0, 8),
    commit: commit.hash,
    author: commit.author,
    email: commit.email,
    time: commit.time,
    summary: commit.subject,
  };
}

/** A conflicted file's three sides, from its conflict markers (diff3 style, so the base is there too). */
export function sampleMergeSides(text: string): MergeSides {
  return {
    base: resolveAll(text, 'base'),
    current: resolveAll(text, 'current'),
    incoming: resolveAll(text, 'incoming'),
    currentLabel: 'stripe-elements',
    incomingLabel: 'main',
  };
}
