import type { Backend, Breakpoint, DapMessage, DebugAdapterStatus, DebugConfigurations, DebugProcess } from './api';

/**
 * The browser preview's debugger: Halden's checkout, its payment replayed by a script under js-debug, stops at the
 * breakpoint in pay.ts with a believable call stack, variables and console; steps, continues and ends as the real
 * one does (a parent session and the program's child session, as js-debug starts them).
 */
type DebugBackend = Pick<
  Backend,
  | 'dapConfigurations'
  | 'dapAdapters'
  | 'dapInstall'
  | 'dapStart'
  | 'dapRequest'
  | 'dapStop'
  | 'debugBreakpoints'
  | 'debugSetBreakpoints'
  | 'debugSource'
  | 'debugExceptionFilters'
  | 'debugSetExceptionFilters'
  | 'debugProcesses'
  | 'testDebugConfig'
>;

const ROOT = '/Users/jules/dev/halden-store';
const PAY = 'apps/web/src/checkout/pay.ts';
const SCRIPT = 'apps/web/scripts/replay-payment.ts';
const PARENT = 'demo-replay';
const CHILD = 'demo-replay-41213';

const breakpoints = new Map<string, Breakpoint[]>([
  [
    'sample-checkout',
    [
      { path: PAY, line: 20, enabled: true },
      { path: PAY, line: 26, logMessage: 'order {cartId} → {order.status}', enabled: true },
      { path: 'apps/web/src/checkout/CheckoutForm.tsx', line: 33, condition: "coupon !== ''", enabled: false },
    ],
  ],
]);

const adapters: DebugAdapterStatus[] = [
  {
    id: 'node',
    name: 'js-debug',
    installed: true,
    plan: { how: 'GitHub release of microsoft/vscode-js-debug', blocked: null },
    exceptionFilters: [
      { filter: 'all', label: 'Caught Exceptions', default: false },
      { filter: 'uncaught', label: 'Uncaught Exceptions', default: false },
    ],
  },
  {
    id: 'lldb',
    name: 'CodeLLDB',
    installed: false,
    plan: { how: 'GitHub release of vadimcn/codelldb', blocked: null },
    exceptionFilters: [{ filter: 'rust_panic', label: 'Rust: on panic', default: true }],
  },
  {
    id: 'python',
    name: 'debugpy',
    installed: false,
    plan: { how: 'pip: debugpy, in a venv of its own', blocked: null },
    exceptionFilters: [
      { filter: 'raised', label: 'Raised Exceptions', default: false },
      { filter: 'uncaught', label: 'Uncaught Exceptions', default: true },
      { filter: 'userUnhandled', label: 'User Uncaught Exceptions', default: false },
    ],
  },
];

const configurations: DebugConfigurations = {
  launchJson: true,
  configs: [
    {
      name: 'Checkout: replay a payment',
      type: 'node',
      request: 'launch',
      adapter: 'node',
      source: 'launch.json',
      config: {
        name: 'Checkout: replay a payment',
        type: 'node',
        request: 'launch',
        program: '${workspaceFolder}/apps/web/scripts/replay-payment.ts',
        args: ['pi_3QhXk2LtH8'],
        env: { STRIPE_KEY: '${env:STRIPE_TEST_KEY}' },
      },
    },
    {
      name: 'Web: Next.js server',
      type: 'node',
      request: 'launch',
      adapter: 'node',
      source: 'launch.json',
      config: {
        name: 'Web: Next.js server',
        type: 'node',
        request: 'launch',
        runtimeExecutable: 'pnpm',
        runtimeArgs: ['--filter', 'web', 'dev'],
      },
    },
    {
      name: 'Recommender: pytest',
      type: 'debugpy',
      request: 'launch',
      adapter: 'python',
      source: 'launch.json',
      config: {
        name: 'Recommender: pytest',
        type: 'debugpy',
        request: 'launch',
        module: 'pytest',
        cwd: '${workspaceFolder}/services/recommender',
      },
    },
    {
      name: 'Storefront in Chrome',
      type: 'chrome',
      request: 'launch',
      adapter: null,
      source: 'launch.json',
      config: { name: 'Storefront in Chrome', type: 'chrome', request: 'launch', url: 'http://localhost:3000' },
    },
    {
      name: 'Attach to Node process',
      type: 'pwa-node',
      request: 'attach',
      adapter: 'node',
      source: 'generated',
      config: {
        name: 'Attach to Node process',
        type: 'pwa-node',
        request: 'attach',
        processId: '${command:pickNodeProcess}',
      },
    },
  ],
  notes: [
    '“Storefront in Chrome” is a chrome configuration: AVA debugs Node, Rust/C/C++ (CodeLLDB) and Python so far.',
  ],
};

const processes: DebugProcess[] = [
  ['node', 'node scripts/replay-payment.ts pi_3QhXk2LtH8', 41_213, 42, true],
  ['node', 'next-server (v15.1.0)', 40_871, 1920, true],
  ['node', 'node /Users/jules/dev/halden-store/node_modules/.bin/next dev --turbopack', 40_866, 1922, true],
  ['uvicorn', 'python -m uvicorn recommender.app:app --port 8100 --reload', 40_702, 5400, false],
  ['postgres', 'postgres: halden halden_dev 127.0.0.1(53122) idle', 39_912, 91_000, false],
  [
    'node',
    'node /Users/jules/dev/halden-store/node_modules/.bin/tsc --watch --preserveWatchOutput',
    38_220,
    98_000,
    true,
  ],
].map(([name, command, pid, elapsed, node]) => ({
  name: String(name),
  command: String(command),
  pid: Number(pid),
  elapsed: Number(elapsed),
  node: Boolean(node),
}));

/** Node's own source, as the adapter gives it. */
const TASK_QUEUES = `'use strict';

const { runNextTicks, setTickCallback } = internalBinding('task_queue');

${'// …\n'.repeat(84)}
function processTicksAndRejections() {
  let tock;
  do {
    while ((tock = queue.shift()) !== null) {
      const asyncId = tock[async_id_symbol];
      emitBefore(asyncId, tock[trigger_async_id_symbol], tock);
      try {
        const callback = tock.callback;
        if (tock.args === undefined) {
          callback();
        } else {
          callback(...tock.args);
        }
      } finally {
        if (destroyHooksExist()) emitDestroy(asyncId);
      }
      emitAfter(asyncId);
    }
    runMicrotasks();
  } while (!queue.isEmpty() || processPromiseRejections());
  setHasTickScheduled(false);
}
`;

let exceptionFilters: Record<string, string[]> = {};
/** The exception the payment ends on, when the project stops on them: once per run. */
let thrown = false;
const EXCEPTION = 'SyntaxError: Unexpected end of JSON input';

type Var = { name: string; value: string; type?: string; variablesReference: number; evaluateName?: string };
const v = (name: string, value: string, ref = 0, type?: string): Var => ({
  name,
  value,
  variablesReference: ref,
  type,
  evaluateName: name,
});

/** The program's state: the lines it goes through in pay.ts, and where it is. */
const STOPS = [20, 21, 26, 27];
let at = 0;
let emit: ((m: DapMessage) => void) | null = null;
let running = false;
const coupon = { value: '"SPRING15"' };

function locals(): Var[] {
  const list = [
    v('cartId', '"cart_7Hq2"', 0, 'string'),
    v('coupon', coupon.value, 0, 'string'),
    v('elements', 'StripeElements {_commonOptions: {…}, update: ƒ, getElement: ƒ, …}', 110, 'StripeElements'),
    v('error', 'undefined', 0, 'undefined'),
    v(
      'paymentIntent',
      '{id: "pi_3QhXk2LtH8", object: "payment_intent", amount: 8450, currency: "eur", status: "succeeded", …}',
      111,
      'PaymentIntent',
    ),
    v('stripe', 'Stripe {_apiKey: "pk_test_51Qh…", _apiVersion: "2025-03-31.basil", …}', 112, 'Stripe'),
    v('this', 'undefined', 0, 'undefined'),
  ];
  if ((STOPS[at] ?? 0) >= 26)
    list.splice(
      4,
      0,
      v(
        'order',
        'Response {status: 201, ok: true, url: "http://localhost:3000/api/carts/cart_7Hq2/order", …}',
        113,
        'Response',
      ),
    );
  return list;
}

const CHILDREN: Record<number, () => Var[]> = {
  100: locals,
  101: () => [v('attempts', '1', 0, 'number'), v('log', 'ƒ log(message, fields)', 120, 'Function')],
  102: () => [
    v('Buffer', 'ƒ Buffer(arg, encodingOrOffset, length)', 121),
    v('fetch', 'ƒ fetch(input, init = undefined)', 122),
    v('process', "process {version: 'v22.12.0', versions: {…}, arch: 'arm64', …}", 123),
    v('structuredClone', 'ƒ structuredClone()', 0),
  ],
  110: () => [
    v('_commonOptions', '{clientSecret: "pi_3QhXk2LtH8_secret_…", appearance: {…}}', 0),
    v('getElement', 'ƒ getElement(type)', 0),
    v('update', 'ƒ update(options)', 0),
  ],
  111: () => [
    v('amount', '8450', 0, 'number'),
    v('client_secret', '"pi_3QhXk2LtH8_secret_Wq9…"', 0, 'string'),
    v('currency', '"eur"', 0, 'string'),
    v('id', '"pi_3QhXk2LtH8"', 0, 'string'),
    v('object', '"payment_intent"', 0, 'string'),
    v('payment_method', '"pm_1QhXjyLtH8"', 0, 'string'),
    v('status', '"succeeded"', 0, 'string'),
  ],
  112: () => [
    v('_apiKey', '"pk_test_51Qh…"', 0),
    v('_apiVersion', '"2025-03-31.basil"', 0),
    v('_stripeAccount', 'null', 0),
  ],
  113: () => [
    v('ok', 'true', 0, 'boolean'),
    v('status', '201', 0, 'number'),
    v('statusText', '"Created"', 0),
    v('url', '"http://localhost:3000/api/carts/cart_7Hq2/order"', 0),
  ],
};

function frames() {
  const line = STOPS[at] ?? 20;
  return [
    { id: 1, name: 'confirmPayment', line, column: 3, source: { name: 'pay.ts', path: `${ROOT}/${PAY}` } },
    { id: 2, name: 'replay', line: 18, column: 22, source: { name: 'replay-payment.ts', path: `${ROOT}/${SCRIPT}` } },
    { id: 3, name: 'main', line: 31, column: 3, source: { name: 'replay-payment.ts', path: `${ROOT}/${SCRIPT}` } },
    {
      id: 4,
      name: 'processTicksAndRejections',
      line: 105,
      column: 5,
      presentationHint: 'subtle',
      source: {
        name: 'task_queues',
        path: '<node_internals>/internal/process/task_queues',
        presentationHint: 'deemphasize',
      },
    },
  ];
}

const say = (session: string, output: string, category = 'stdout') =>
  emit?.({ kind: 'event', session, event: 'output', body: { category, output } });

function stop(reason: string) {
  running = false;
  emit?.({ kind: 'event', session: CHILD, event: 'stopped', body: { reason, threadId: 1, allThreadsStopped: true } });
}

function finish() {
  running = false;
  say(CHILD, 'order cart_7Hq2 → 201\n', 'console');
  say(CHILD, '✓ Replayed pi_3QhXk2LtH8: order ord_5521 created (84,50 €)\n');
  emit?.({ kind: 'event', session: CHILD, event: 'exited', body: { exitCode: 0 } });
  end();
}

function end() {
  const done = emit;
  emit = null;
  running = false;
  done?.({ kind: 'event', session: CHILD, event: 'terminated', body: {} });
  done?.({ kind: 'ended', session: CHILD });
  done?.({ kind: 'ended', session: PARENT });
}

const later = (ms: number, f: () => void) => setTimeout(f, ms);

function evaluateIn(expression: string): { result: string; variablesReference: number } {
  const text = expression.trim();
  const known: Record<string, { result: string; variablesReference: number }> = {
    'paymentIntent.amount / 100': { result: '84.5', variablesReference: 0 },
    'paymentIntent.amount': { result: '8450', variablesReference: 0 },
    'paymentIntent.status': { result: '"succeeded"', variablesReference: 0 },
    'paymentIntent.id': { result: '"pi_3QhXk2LtH8"', variablesReference: 0 },
    'order.status': { result: '201', variablesReference: 0 },
    'location.origin': { result: '"http://localhost:3000"', variablesReference: 0 },
  };
  if (known[text]) return known[text];
  const local = locals().find((l) => l.name === text);
  if (local) return { result: local.value, variablesReference: local.variablesReference };
  throw new Error(`ReferenceError: ${text.split('.')[0]} is not defined`);
}

export const sampleDebug: DebugBackend = {
  dapConfigurations: async () => {
    await new Promise((r) => setTimeout(r, 120));
    return configurations;
  },
  dapAdapters: async () => adapters.map((a) => ({ ...a })),
  dapInstall: async (id, onProgress) => {
    const adapter = adapters.find((a) => a.id === id);
    for (const step of [`Looking for the latest ${adapter?.name ?? id}…`, 'Downloading…', 'Unpacking…']) {
      onProgress(step);
      await new Promise((r) => setTimeout(r, 700));
    }
    if (adapter) adapter.installed = true;
  },
  dapStart: async (projectId, config, _file, onMessage) => {
    const attached = config.request === 'attach';
    const played = attached || /^(Checkout: replay|Debug test:)/.test(String(config.name));
    if (!played || config.type === 'debugpy') {
      await new Promise((r) => setTimeout(r, 600));
      throw new Error(
        config.type === 'debugpy'
          ? 'debugpy is not installed: install it from the Run and Debug view.'
          : 'Could not start the Next.js server in the preview: try "Checkout: replay a payment".',
      );
    }
    emit = onMessage;
    at = 0;
    thrown = false;
    coupon.value = '"SPRING15"';
    running = true;
    const caps = {
      supportsConfigurationDoneRequest: true,
      supportsSetVariable: true,
      supportsEvaluateForHovers: true,
      supportsConditionalBreakpoints: true,
      supportsHitConditionalBreakpoints: true,
      supportsLogPoints: true,
      supportsExceptionInfoRequest: true,
      exceptionBreakpointFilters: adapters[0]?.exceptionFilters,
    };
    onMessage({
      kind: 'session',
      session: PARENT,
      parent: null,
      name: String(config.name),
      root: ROOT,
      adapter: 'node',
      attached,
    });
    onMessage({ kind: 'capabilities', session: PARENT, capabilities: caps });
    await new Promise((r) => setTimeout(r, 350));
    onMessage({
      kind: 'session',
      session: CHILD,
      parent: PARENT,
      name: 'replay-payment.ts [41213]',
      root: ROOT,
      adapter: 'node',
      attached,
    });
    onMessage({ kind: 'capabilities', session: CHILD, capabilities: caps });
    say(CHILD, 'Debugger attached.\n', 'console');
    const mine = (breakpoints.get(projectId) ?? []).filter((b) => b.enabled);
    for (const path of new Set(mine.map((b) => b.path))) {
      onMessage({
        kind: 'breakpoints',
        session: CHILD,
        path,
        breakpoints: mine
          .filter((b) => b.path === path)
          .map((b, i) => ({ line: b.line, id: i + 1, verified: true, actual: b.line, message: null })),
      });
    }
    say(CHILD, 'Replaying payment pi_3QhXk2LtH8 for cart_7Hq2 (coupon SPRING15) against Stripe test mode…\n');
    later(450, () => stop('breakpoint'));
    return PARENT;
  },
  dapRequest: async (_session, command, args) => {
    await new Promise((r) => setTimeout(r, 40));
    switch (command) {
      case 'threads':
        return { threads: [{ id: 1, name: 'replay-payment.ts [41213]' }] };
      case 'stackTrace':
        return { stackFrames: frames(), totalFrames: 4 };
      case 'scopes':
        return args.frameId === 1
          ? {
              scopes: [
                { name: 'Local: confirmPayment', variablesReference: 100, expensive: false },
                { name: 'Closure', variablesReference: 101, expensive: false },
                { name: 'Global', variablesReference: 102, expensive: true },
              ],
            }
          : { scopes: [{ name: 'Local', variablesReference: 101, expensive: false }] };
      case 'variables':
        return { variables: CHILDREN[Number(args.variablesReference)]?.() ?? [] };
      case 'evaluate':
        return evaluateIn(String(args.expression ?? ''));
      case 'setVariable':
        if (args.name === 'coupon') coupon.value = String(args.value);
        return { value: String(args.value) };
      case 'next':
      case 'stepIn':
        running = true;
        at += 1;
        later(250, () => (at < STOPS.length ? stop('step') : finish()));
        return {};
      case 'stepOut':
      case 'continue':
        running = true;
        if (exceptionFilters.node?.length && !thrown) {
          thrown = true;
          at = 2;
          later(400, () => stop('exception'));
        } else later(400, finish);
        return {};
      case 'exceptionInfo':
        return { exceptionId: 'SyntaxError', description: EXCEPTION, breakMode: 'always' };
      case 'pause':
        if (running) later(100, () => stop('pause'));
        return {};
      default:
        return {};
    }
  },
  dapStop: async () => {
    later(150, end);
  },
  debugSource: async () => {
    await new Promise((r) => setTimeout(r, 120));
    return TASK_QUEUES;
  },
  debugExceptionFilters: async () => exceptionFilters,
  debugSetExceptionFilters: async (_projectId, adapter, filters) => {
    exceptionFilters = { ...exceptionFilters, [adapter]: filters };
    return exceptionFilters;
  },
  debugProcesses: async () => {
    await new Promise((r) => setTimeout(r, 200));
    return processes;
  },
  testDebugConfig: async (_projectId, runnerId, target) => ({
    name: `Debug test: ${target.name ?? target.file ?? 'tests'}`,
    type: runnerId.startsWith('pytest') ? 'debugpy' : 'pwa-node',
    request: 'launch',
  }),
  debugBreakpoints: async (projectId) => breakpoints.get(projectId) ?? [],
  debugSetBreakpoints: async (projectId, path, list) => {
    const others = (breakpoints.get(projectId) ?? []).filter((b) => b.path !== path);
    const all = [...others, ...list.map((b) => ({ ...b, path }))];
    breakpoints.set(projectId, all);
    if (emit) {
      emit({
        kind: 'breakpoints',
        session: CHILD,
        path,
        breakpoints: list
          .filter((b) => b.enabled)
          .map((b, i) => ({ line: b.line, id: 100 + i, verified: true, actual: b.line, message: null })),
      });
    }
    return all;
  },
};
