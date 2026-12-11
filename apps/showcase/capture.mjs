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
  { width = 1440, height = 900, storage = {}, scheme = 'dark', values = {}, companion = false } = {},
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
  await page.goto(URL);
  await page.waitForTimeout(1500);
  // No caret blinking, no hover left over.
  await page.mouse.move(width - 2, height / 2);
  return { page, context };
}

const project = (projectId, tab) => ({ projectId, home: false, profile: false, tab });

async function shot(name, page, clip) {
  await page.screenshot({ path: join(shots, `${name}.png`), ...(clip ? { clip } : {}) });
  console.log(`shot ${name}`);
}

/** Records the page while `act` runs, frame by frame through the DevTools screencast, into an MP4. */
async function record(name, page, act, { fps = 30 } = {}) {
  const dir = join(clips, `${name}.frames`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    frames.push({ data, time: metadata.timestamp });
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  await page.waitForTimeout(300);
  const start = Date.now() / 1000;
  await act();
  await page.waitForTimeout(400);
  const end = Date.now() / 1000;
  await cdp.send('Page.stopScreencast');
  // The screencast sends a frame on each change: hold each one until the next, at a steady frame rate.
  let n = 0;
  for (let t = start, i = 0; t <= end && frames.length > 0; t += 1 / fps) {
    while (i + 1 < frames.length && frames[i + 1].time <= t) i++;
    writeFileSync(join(dir, `${String(n++).padStart(5, '0')}.png`), Buffer.from(frames[i].data, 'base64'));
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
      join(dir, '%05d.png'),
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
  console.log(`clip ${name} (${n} frames)`);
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
  async hermes() {
    const { page, context } = await open({}, { storage: { 'ava.home.tab': 'configuration' } });
    await page.waitForTimeout(1000);
    await shot('hermes', page);
    await context.close();
  },
};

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
