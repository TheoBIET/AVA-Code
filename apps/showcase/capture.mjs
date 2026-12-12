/*
 * Captures the demo projects of `pnpm dev:web` (apps/desktop/src/lib/sampleData.ts): screenshots into public/shots,
 * screen recordings into public/clips, for the Remotion compositions and the README.
 *
 *   pnpm --filter @ava/showcase capture            everything
 *   pnpm --filter @ava/showcase capture home board  only these
 *
 * Builds the UI and serves it with `vite preview` on port 1531 (a production build: no development badge);
 * CAPTURE_PORT picks another port, SKIP_BUILD=1 reuses the last build. The views of the website's tour are shot dark
 * and light (`<name>-light.png`): the website shows the one that matches the visitor's system.
 *
 * The `demo-*` jobs record the website's end-to-end clips, 16:10, a cursor drawn on the page: what happens in them is
 * the demo backend's scripted agents (lib/demoTerminal.ts, lib/browserBackend.ts). Each writes, beside its clip, the
 * moments it marked (`<name>.json`), which the Remotion compositions time their captions and zooms on.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = join(here, '../desktop');
const shots = join(here, 'public/shots');
const clips = join(here, 'public/clips');
const PORT = Number(process.env.CAPTURE_PORT ?? 1531);
const URL = `http://localhost:${PORT}/`;
/** 10:24 on a Tuesday morning: the home says good morning. */
const NOW = new Date('2026-12-08T10:24:00');

const only = process.argv.slice(2);
const wanted = (name) => only.length === 0 || only.includes(name);

mkdirSync(shots, { recursive: true });
mkdirSync(clips, { recursive: true });

if (!process.env.SKIP_BUILD) {
  const build = spawnSync('pnpm', ['exec', 'vite', 'build'], { cwd: desktop, stdio: 'inherit' });
  if (build.status !== 0) process.exit(build.status ?? 1);
}
const server = spawn('pnpm', ['exec', 'vite', 'preview', '--port', String(PORT), '--strictPort'], {
  cwd: desktop,
  stdio: 'ignore',
  detached: true,
});
const stop = () => {
  try {
    process.kill(-server.pid);
  } catch {
    // Already stopped.
  }
};
process.on('exit', stop);
for (let i = 0; i < 150; i++) {
  if (
    await fetch(URL).then(
      (r) => r.ok,
      () => false,
    )
  )
    break;
  await new Promise((r) => setTimeout(r, 200));
}

const browser = await chromium.launch();

/**
 * A fresh page on a project and a tab, as AVA reopens where it was left. The companion stays out of the picture unless
 * asked for: it would sit on the content in every shot.
 */
async function open(
  state = {},
  { width = 1440, height = 900, storage = {}, scheme = 'dark', values = {}, companion = false, cursor = false } = {},
) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scheme });
  const page = await context.newPage();
  // Starts at NOW and runs on: the chat's tool calls and turns take the time they take.
  await page.clock.install({ time: NOW });
  const page_ = { projectId: null, home: true, profile: false, tab: 'overview', ...state };
  const extra = {
    ...storage,
    // No GitHub star card when an agent finishes a turn.
    'ava.sample.settings': JSON.stringify({
      'appearance.theme': scheme,
      'companion.enabled': companion,
      'nudges.githubStar': 'starred',
      ...values,
    }),
  };
  await page.addInitScript(
    ([pageState, extra]) => {
      if (sessionStorage.getItem('captured')) return;
      sessionStorage.setItem('captured', '1');
      localStorage.clear();
      localStorage.setItem('ava.page', JSON.stringify(pageState));
      for (const [key, value] of Object.entries(extra)) localStorage.setItem(key, value);
    },
    [page_, extra],
  );
  if (cursor) await page.addInitScript(drawCursor);
  await page.goto(URL);
  await page.waitForTimeout(1500);
  // No caret blinking, no hover left over.
  await page.mouse.move(width - 2, height / 2);
  return { page, context };
}

/**
 * A pointer drawn on the page for the clips (headless Chrome draws none): it follows the mouse, and a ring marks each
 * click. Runs in the page.
 */
function drawCursor() {
  const install = () => {
    const pointer = document.createElement('div');
    pointer.innerHTML =
      '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M5 2.5v16.2l4.1-3.9 2.7 6.2 2.6-1.1-2.6-6.1h5.7z" fill="#fff" stroke="#16171b" stroke-width="1.2" stroke-linejoin="round"/></svg>';
    Object.assign(pointer.style, {
      position: 'fixed',
      left: '0',
      top: '0',
      zIndex: '2147483647',
      pointerEvents: 'none',
      transform: 'translate(-60px, -60px)',
      filter: 'drop-shadow(0 2px 3px rgb(0 0 0 / 0.45))',
    });
    document.documentElement.appendChild(pointer);
    addEventListener(
      'mousemove',
      (e) => (pointer.style.transform = `translate(${e.clientX - 5.4}px, ${e.clientY - 2.7}px)`),
      true,
    );
    addEventListener(
      'mousedown',
      (e) => {
        const ring = document.createElement('div');
        Object.assign(ring.style, {
          position: 'fixed',
          left: `${e.clientX - 14}px`,
          top: `${e.clientY - 14}px`,
          width: '28px',
          height: '28px',
          borderRadius: '50%',
          border: '2px solid rgb(255 255 255 / 0.7)',
          zIndex: '2147483646',
          pointerEvents: 'none',
          transition: 'transform 380ms ease-out, opacity 380ms ease-out',
        });
        document.documentElement.appendChild(ring);
        requestAnimationFrame(() => {
          ring.style.transform = 'scale(1.7)';
          ring.style.opacity = '0';
        });
        setTimeout(() => ring.remove(), 450);
      },
      true,
    );
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', install);
  else install();
}

/** Where the mouse is, per page: the next move starts there. */
const pointers = new WeakMap();

/** Moves the mouse to a point as a hand would: eased, over about half a second. */
async function glide(page, x, y) {
  const from = pointers.get(page) ?? { x: x + 160, y: y + 90 };
  const steps = Math.round(Math.min(36, Math.max(14, Math.hypot(x - from.x, y - from.y) / 22)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const k = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
    await page.mouse.move(from.x + (x - from.x) * k, from.y + (y - from.y) * k);
    await page.waitForTimeout(16);
  }
  pointers.set(page, { x, y });
}

/** Glides to an element and clicks it; `at` is where in it, from 0 to 1 (its centre by default). */
async function press(page, locator, { at = [0.5, 0.5] } = {}) {
  await locator.waitFor({ state: 'visible', timeout: 20_000 });
  // A long list (Settings' pages) may hide it below its fold.
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error('Nothing to click');
  await glide(page, box.x + box.width * at[0], box.y + box.height * at[1]);
  await page.waitForTimeout(140);
  await page.mouse.down();
  await page.waitForTimeout(70);
  await page.mouse.up();
}

/** Types as a person does: a little unevenly. */
async function typeIn(page, text, delay = 42) {
  for (const char of text) {
    await page.keyboard.type(char);
    await page.waitForTimeout(delay * (0.6 + ((char.charCodeAt(0) * 7) % 10) / 12));
  }
}

const project = (projectId, tab) => ({ projectId, home: false, profile: false, tab });

async function shot(name, page, clip) {
  await page.screenshot({ path: join(shots, `${name}.png`), ...(clip ? { clip } : {}) });
  console.log(`shot ${name}`);
}

/**
 * Records the page while `act` runs, frame by frame through the DevTools screencast, into an MP4. `act` gets a `mark`
 * function: the moments it marks are written to `<name>.json`, in seconds from the start of the clip. JPEG frames keep
 * the screencast's pace on long clips at full resolution.
 */
async function record(name, page, act, { fps = 30, format = 'png' } = {}) {
  const dir = join(clips, `${name}.frames`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    frames.push({ data, time: metadata.timestamp });
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  // At the page's own resolution (2× its size), not the viewport's.
  const viewport = page.viewportSize() ?? { width: 1440, height: 900 };
  await cdp.send('Page.startScreencast', {
    format,
    quality: 92,
    maxWidth: viewport.width * 2,
    maxHeight: viewport.height * 2,
    everyNthFrame: 1,
  });
  await page.waitForTimeout(300);
  const start = Date.now() / 1000;
  const marks = {};
  await act((label) => {
    marks[label] = Number((Date.now() / 1000 - start).toFixed(2));
  });
  await page.waitForTimeout(400);
  const end = Date.now() / 1000;
  await cdp.send('Page.stopScreencast');
  // The screencast sends a frame on each change: hold each one until the next, at a steady frame rate.
  let n = 0;
  for (let t = start, i = 0; t <= end && frames.length > 0; t += 1 / fps) {
    while (i + 1 < frames.length && frames[i + 1].time <= t) i++;
    writeFileSync(join(dir, `${String(n++).padStart(5, '0')}.${format}`), Buffer.from(frames[i].data, 'base64'));
  }
  const out = join(clips, `${name}.mp4`);
  const ffmpeg = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-loglevel',
      'error',
      '-framerate',
      String(fps),
      '-i',
      join(dir, `%05d.${format}`),
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '14',
      '-vf',
      'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      out,
    ],
    { stdio: 'inherit' },
  );
  rmSync(dir, { recursive: true, force: true });
  if (ffmpeg.status !== 0) throw new Error(`ffmpeg failed for ${name}`);
  writeFileSync(join(clips, `${name}.json`), JSON.stringify({ duration: Number((end - start).toFixed(2)), marks }));
  console.log(`clip ${name} (${n} frames, ${frames.length} from the screencast, ${(end - start).toFixed(1)} s)`);
}

/** Opens a file of the explorer, folder by folder. */
async function openFile(page, path) {
  const parts = path.split('/');
  for (let i = 1; i <= parts.length; i++) {
    await page.locator(`[role="treeitem"][data-path="${parts.slice(0, i).join('/')}"]`).click();
    await page.waitForTimeout(i === parts.length ? 1200 : 450);
  }
}

/** Opens a session from the sidebar, by the name under its creature. */
async function openSession(page, name) {
  await page.getByLabel('Sidebar').getByText(name, { exact: true }).first().click();
}

/** The board without the explorer, so every column shows. */
const closed = { 'ava.explorer': 'closed' };
/** The sidebar folded into its rail: the current project alone, the room for the content. */
const rail = { 'ava.sidebar': 'rail' };

/** Each job gets the scheme to shoot in and the suffix of its file name (`-light` in light). */
const jobs = {
  async home({ scheme, suffix }) {
    const { page, context } = await open({}, { scheme, companion: true });
    await shot(`home${suffix}`, page);
    await context.close();
  },
  async overview({ scheme, suffix }) {
    const { page, context } = await open(project('sample-checkout', 'overview'), { scheme, storage: closed });
    await page.waitForTimeout(800);
    await shot(`overview${suffix}`, page);
    await context.close();
  },
  /** 16:10 as the website shows it, the sidebar in its rail: every column, Done folded at the end. */
  async board({ scheme, suffix }) {
    const { page, context } = await open(project('sample-checkout', 'tasks'), {
      width: 1840,
      height: 1150,
      scheme,
      storage: { ...closed, ...rail },
    });
    await shot(`board${suffix}`, page);
    await context.close();
  },
  async task({ scheme, suffix }) {
    const { page, context } = await open(project('sample-checkout', 'tasks'), {
      width: 1680,
      height: 1050,
      scheme,
      storage: closed,
    });
    await page.getByText('Wire Stripe Elements into the checkout form').first().click();
    await page.waitForTimeout(1200);
    await shot(`task${suffix}`, page);
    await context.close();
  },
  async code({ scheme, suffix }) {
    const { page, context } = await open(project('sample-checkout', 'code'), { scheme });
    await openFile(page, 'apps/web/src/checkout/CheckoutForm.tsx');
    await shot(`code${suffix}`, page);
    await context.close();
  },
  /** Claude Code at work in the Stripe Elements session: the recorded session of lib/demoTerminal.ts. */
  async terminal() {
    const { page, context } = await open(project('sample-checkout', 'tasks'), { storage: closed });
    await record('terminal', page, async () => {
      await page.waitForTimeout(600);
      await openSession(page, 'Stripe Elements');
      await page.waitForTimeout(11_500);
    });
    await shot('terminal', page);
    await context.close();
  },
  /** The same session as a chat (lib/demoChat.ts), once its permission is given and the tests have run. */
  async chat({ scheme, suffix }) {
    const { page, context } = await open(project('sample-checkout', 'tasks'), {
      scheme,
      storage: closed,
      values: { 'agents.interface': 'chat' },
    });
    // The project's own folder plays the same chat: answered and read to its end too, so only Partial refunds waits
    // for you.
    await openSession(page, 'halden-store');
    await page.getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 20_000 });
    await page.waitForTimeout(9000);
    await openSession(page, 'Stripe Elements');
    await page.getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 20_000 });
    await page.waitForTimeout(9000);
    await page.mouse.move(2, 450);
    await shot(`chat${suffix}`, page);
    await context.close();
  },
  async team({ scheme, suffix }) {
    const { page, context } = await open(project('sample-checkout', 'team'), { scheme, storage: closed });
    await page.waitForTimeout(800);
    await shot(`team${suffix}`, page);
    await context.close();
  },
  async usage() {
    const { page, context } = await open();
    await page
      .getByRole('button', { name: /settings/i })
      .first()
      .click();
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Usage and costs' }).first().click();
    await page.waitForTimeout(1500);
    await shot('usage', page);
    await context.close();
  },
  async palette() {
    const { page, context } = await open(project('sample-checkout', 'tasks'), { storage: closed });
    await record('palette', page, async () => {
      await page.keyboard.press('Meta+k');
      await page.waitForTimeout(700);
      await page.keyboard.type('checkout', { delay: 90 });
      await page.waitForTimeout(1500);
    });
    await shot('palette', page);
    await context.close();
  },
  async profile({ scheme, suffix }) {
    const { page, context } = await open({ projectId: null, home: false, profile: true, tab: 'overview' }, { scheme });
    await page.waitForTimeout(1200);
    await shot(`profile${suffix}`, page);
    await context.close();
  },
  async chat() {
    const { page, context } = await open({}, { storage: { 'ava.home.tab': 'chat', 'ava.home.chat': 'home-weekly' } });
    await page.waitForTimeout(1500);
    await shot('chat', page);
    await context.close();
  },
};

/** The website's end-to-end clips: 1680×1050 (16:10), the pointer drawn, JPEG frames. */
const DEMO = { width: 1680, height: 1050, cursor: true };
const demo = { format: 'jpeg' };
const sidebar = (page, name) => page.getByLabel('Sidebar').getByText(name, { exact: true }).first();

/** Claude Code's proposal for pay.ts in the Code clip: a declined card says why. */
const PAY_PROPOSAL = `import type { Stripe, StripeElements } from '@stripe/stripe-js';

import { declineMessage } from './declines';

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
  // A declined card says why, in the shopper's words, from Stripe's decline code.
  if (error) return { ok: false, message: declineMessage(error.decline_code ?? error.code, navigator.language) };
  const order = await fetch(\`/api/carts/\${cartId}/order\`, {
    method: 'POST',
    headers: { 'Idempotency-Key': paymentIntent.id },
    body: JSON.stringify({ coupon }),
  });
  return { ok: true, orderId: (await order.json()).id };
}
`;

Object.assign(jobs, {
  /** A task written on the board and given to the Developer bot: it works in its own session and asks for review. */
  async 'demo-board-to-agents'() {
    const { page, context } = await open(project('sample-checkout', 'tasks'), { ...DEMO, storage: closed });
    const title = 'Show delivery dates at checkout';
    await record(
      'demo-board-to-agents',
      page,
      async (mark) => {
        await page.waitForTimeout(900);
        mark('newTask');
        await press(page, page.getByRole('button', { name: /New task/ }).first());
        await page.waitForTimeout(400);
        await typeIn(page, title);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(500);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(500);
        mark('open');
        await press(page, page.getByText(title).first());
        await page.waitForTimeout(900);
        mark('describe');
        await press(page, page.locator('.ProseMirror').first(), { at: [0.2, 0.5] });
        await typeIn(
          page,
          'Each shipping option says when the parcel arrives, from the carrier’s days and the warehouse cut-off.',
          16,
        );
        await page.waitForTimeout(500);
        mark('assign');
        await press(page, page.getByRole('button', { name: 'Assign' }));
        await page.waitForTimeout(600);
        await press(page, page.locator('[role^=menuitem]', { hasText: 'Developer' }).first());
        await page.waitForTimeout(500);
        await page.keyboard.press('Escape');
        mark('assigned');
        // The orchestrator starts the Developer in its own session; the task moves to In progress under its name.
        await page.waitForTimeout(4200);
        await press(page, page.getByRole('button', { name: 'Close' }).first());
        mark('board');
        await page.waitForTimeout(2600);
        mark('session');
        await press(page, sidebar(page, title));
        await page.waitForTimeout(10_500);
        mark('back');
        await press(page, sidebar(page, 'Tasks'));
        await page.waitForTimeout(2200);
        mark('card');
        await press(page, page.getByText(title).first());
        await page.waitForTimeout(3200);
        mark('end');
      },
      demo,
    );
    await context.close();
  },
  /** The project's orchestrator, asked for work, starts three members on the ready tasks; the board moves by itself. */
  async 'demo-orchestrator'() {
    const { page, context } = await open(project('sample-checkout', 'code'), { ...DEMO, storage: closed });
    await page.waitForTimeout(1200);
    await record(
      'demo-orchestrator',
      page,
      async (mark) => {
        await page.waitForTimeout(800);
        mark('ask');
        await press(page, page.locator('.xterm').first(), { at: [0.3, 0.35] });
        await typeIn(page, 'Get the team going on what is ready for 2.5.0', 38);
        await page.waitForTimeout(300);
        await page.keyboard.press('Enter');
        mark('asked');
        await page.waitForTimeout(9800);
        mark('board');
        await press(page, sidebar(page, 'Tasks'));
        await page.waitForTimeout(15_000);
        mark('team');
        await press(page, sidebar(page, 'Home'));
        await page.waitForTimeout(700);
        await press(page, sidebar(page, 'Team'));
        await page.waitForTimeout(4500);
        mark('end');
      },
      demo,
    );
    await context.close();
  },
  /** Home's chat, your own agent across every project: what blocks the week, then the work handed out, then a schedule. */
  async 'demo-chat'() {
    const { page, context } = await open({}, { ...DEMO, storage: { 'ava.home.tab': 'chat' } });
    await page.waitForTimeout(1800);
    await record(
      'demo-chat',
      page,
      async (mark) => {
        await page.waitForTimeout(700);
        mark('ask');
        await press(page, page.locator('.ProseMirror').last());
        await typeIn(page, 'What’s blocking this week?', 55);
        await page.keyboard.press('Enter');
        mark('asked');
        await page.waitForTimeout(5400);
        mark('answer');
        await page.waitForTimeout(6800);
        mark('follow');
        await typeIn(page, 'Yes, get STO-6 reviewed so the load test can start.', 38);
        await page.keyboard.press('Enter');
        mark('followed');
        await page.waitForTimeout(6500);
        mark('config');
        await press(page, sidebar(page, 'Automations'));
        await page.waitForTimeout(3800);
        mark('end');
      },
      demo,
    );
    await context.close();
  },
  /** The Code tab: Ctrl+K on the pay button, Claude Code's edit to accept as a diff, a commit message by an agent. */
  async 'demo-code-ctrlk'() {
    const { page, context } = await open(project('sample-checkout', 'code'), DEMO);
    await openFile(page, 'apps/web/src/checkout/CheckoutForm.tsx');
    await record(
      'demo-code-ctrlk',
      page,
      async (mark) => {
        await page.waitForTimeout(800);
        // The pay button, half way up the editor: room below it for the proposal.
        await glide(page, 820, 560);
        await page.mouse.wheel(0, 420);
        await page.waitForTimeout(700);
        mark('select');
        await press(page, page.locator('.cm-line', { hasText: '<button type="submit"' }), { at: [0.6, 0.5] });
        await page.keyboard.press('Home');
        await page.keyboard.press('Home');
        for (let i = 0; i < 3; i++) {
          await page.keyboard.press('Shift+ArrowDown');
          await page.waitForTimeout(140);
        }
        await page.waitForTimeout(400);
        mark('ctrlk');
        await page.keyboard.press('Control+k');
        await page.waitForTimeout(500);
        await typeIn(page, 'Show a spinner while paying, keep the button’s width', 40);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(2600);
        mark('accept');
        await press(page, page.getByRole('button', { name: /^Accept/ }).first());
        await page.waitForTimeout(500);
        await page.keyboard.press('Meta+s');
        await page.waitForTimeout(900);
        mark('diff');
        await page.evaluate(
          (contents) =>
            window.dispatchEvent(
              new CustomEvent('ava:demo-diff', {
                detail: {
                  tab: '✻ [Claude Code] pay.ts ⧉',
                  path: '/Users/jules/dev/halden-store/apps/web/src/checkout/pay.ts',
                  contents,
                },
              }),
            ),
          PAY_PROPOSAL,
        );
        await page.waitForTimeout(2600);
        await press(page, page.getByRole('button', { name: 'Accept', exact: true }).first());
        await page.waitForTimeout(900);
        mark('commit');
        await press(page, page.getByRole('tab', { name: /Changes/ }).first());
        await page.waitForTimeout(900);
        await press(page, page.getByRole('button', { name: 'Write the message' }).first());
        await page.waitForTimeout(3000);
        mark('committing');
        await press(page, page.getByRole('button', { name: 'Commit', exact: true }).first());
        await page.waitForTimeout(2200);
        mark('end');
      },
      demo,
    );
    await context.close();
  },
  /** The harness: the memory every agent shares, then the project's skills and MCP servers. */
  async 'demo-memory-skills'() {
    const { page, context } = await open(
      {},
      {
        ...DEMO,
        storage: { ...closed, 'ava.home.tab': 'memory' },
        values: { 'memory.vault': '/Users/jules/Documents/Halden Vault' },
      },
    );
    await page.waitForTimeout(1500);
    await record(
      'demo-memory-skills',
      page,
      async (mark) => {
        await page.waitForTimeout(1200);
        mark('graph');
        await press(page, page.getByRole('button', { name: 'Graph', exact: true }).first());
        await page.waitForTimeout(4200);
        mark('note');
        await press(page, page.getByRole('button', { name: 'Note', exact: true }).first());
        await page.waitForTimeout(500);
        await press(page, page.getByRole('treeitem', { name: /2026-12-09/ }).first());
        await page.waitForTimeout(3600);
        await press(page, page.getByRole('treeitem', { name: /stripe-elements/ }).first());
        await page.waitForTimeout(3200);
        mark('skills');
        await press(
          page,
          page
            .getByLabel('Sidebar')
            .getByRole('button', { name: /Halden Store/ })
            .first(),
        );
        await page.waitForTimeout(900);
        await press(page, sidebar(page, 'Skills & MCP'));
        await page.waitForTimeout(3800);
        mark('mcp');
        await press(page, page.getByText('MCP servers', { exact: true }).first());
        await page.waitForTimeout(4200);
        mark('end');
      },
      demo,
    );
    await context.close();
  },
  /** AVA Code's own board, its experimental builds and their patch notes: AVA builds itself. */
  async 'demo-built-with-ava'() {
    const { page, context } = await open(project('sample-ava', 'tasks'), {
      ...DEMO,
      storage: { ...closed, 'ava.sample.dogfood': '1' },
    });
    await record(
      'demo-built-with-ava',
      page,
      async (mark) => {
        await page.waitForTimeout(2600);
        mark('task');
        await press(page, page.getByText('Tasks that block others').first());
        await page.waitForTimeout(3600);
        await press(page, page.getByRole('button', { name: 'Close' }).first());
        await page.waitForTimeout(500);
        mark('releases');
        await press(page, sidebar(page, 'Releases'));
        await page.waitForTimeout(1600);
        await press(page, page.getByText('0.5.0-exp.6', { exact: true }).first());
        await page.waitForTimeout(2600);
        await press(page, page.getByText('0.5.0-exp.4', { exact: true }).first());
        await page.waitForTimeout(2600);
        mark('notes');
        await press(page, page.getByLabel('Sidebar').getByRole('button', { name: 'Settings', exact: true }));
        // The dialog opens on its General page; let it settle before aiming at its list.
        await page.waitForTimeout(1300);
        await press(page, page.getByRole('button', { name: 'Patch notes' }).first());
        await page.waitForTimeout(1200);
        await press(page, page.getByRole('tab', { name: /^Experimental/ }).first());
        await page.waitForTimeout(4200);
        mark('end');
      },
      demo,
    );
    await context.close();
  },
});

/** The views of the website's tour, shot light as well. */
const BOTH = new Set(['home', 'overview', 'board', 'task', 'chat', 'code', 'team', 'profile']);

let failed = 0;
for (const [name, job] of Object.entries(jobs)) {
  if (!wanted(name)) continue;
  for (const scheme of BOTH.has(name) ? ['dark', 'light'] : ['dark']) {
    try {
      await job({ scheme, suffix: scheme === 'dark' ? '' : '-light' });
    } catch (error) {
      failed++;
      console.error(`${name} (${scheme}) failed: ${error.message}`);
    }
  }
}
await browser.close();
stop();
process.exit(failed > 0 ? 1 : 0);
