/*
 * Captures the demo projects of `pnpm dev:web` (apps/desktop/src/lib/sampleData.ts): screenshots into public/shots,
 * screen recordings into public/clips, for the Remotion compositions and the README.
 *
 *   pnpm --filter @ava/showcase capture            everything
 *   pnpm --filter @ava/showcase capture home board  only these
 *
 * Builds the UI and serves it with `vite preview` on port 1531 (a production build: no development badge).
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
const PORT = 1531;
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
for (let i = 0; i < 50; i++) {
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

/** A fresh page on a project and a tab, as AVA reopens where it was left. */
async function open(state = {}, { width = 1440, height = 900, storage = {}, scheme = 'dark' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scheme });
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  const page_ = { projectId: null, home: true, profile: false, tab: 'overview', ...state };
  await page.addInitScript(
    ([pageState, extra]) => {
      if (sessionStorage.getItem('captured')) return;
      sessionStorage.setItem('captured', '1');
      localStorage.clear();
      localStorage.setItem('ava.page', JSON.stringify(pageState));
      for (const [key, value] of Object.entries(extra)) localStorage.setItem(key, value);
    },
    [page_, storage],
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

const settings = (values) => ({ 'ava.sample.settings': JSON.stringify(values) });

/** Opens a file of the explorer, folder by folder. */
async function openFile(page, path) {
  const parts = path.split('/');
  for (let i = 1; i <= parts.length; i++) {
    await page.locator(`[role="treeitem"][data-path="${parts.slice(0, i).join('/')}"]`).click();
    await page.waitForTimeout(i === parts.length ? 1200 : 450);
  }
}

const jobs = {
  async home() {
    const { page, context } = await open();
    await shot('home', page);
    await context.close();
  },
  async overview() {
    const { page, context } = await open(project('sample-checkout', 'overview'));
    await page.waitForTimeout(800);
    await shot('overview', page);
    await context.close();
  },
  async board() {
    const { page, context } = await open(project('sample-checkout', 'tasks'), {
      width: 1680,
      height: 1000,
      storage: { 'ava.explorer': 'closed' },
    });
    await shot('board', page);
    await context.close();
  },
  async list() {
    const { page, context } = await open(project('sample-checkout', 'tasks'));
    await page.getByRole('tab', { name: 'List' }).first().click();
    await page.waitForTimeout(800);
    await shot('list', page);
    await context.close();
  },
  async task() {
    const { page, context } = await open(project('sample-checkout', 'tasks'), { width: 1680, height: 1000 });
    await page.getByText('Wire Stripe Elements into the checkout form').first().click();
    await page.waitForTimeout(1200);
    await shot('task', page);
    await context.close();
  },
  async code() {
    const { page, context } = await open(project('sample-checkout', 'code'));
    await openFile(page, 'apps/web/src/checkout/CheckoutForm.tsx');
    await shot('code', page);
    await context.close();
  },
  async terminal() {
    const { page, context } = await open(project('sample-checkout', 'tasks'));
    await record('terminal', page, async () => {
      await page.waitForTimeout(600);
      await page.getByRole('tab', { name: 'Code' }).first().click();
      await page.waitForTimeout(11_500);
    });
    await shot('terminal', page);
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
    const { page, context } = await open(project('sample-checkout', 'tasks'));
    await record('palette', page, async () => {
      await page.keyboard.press('Meta+k');
      await page.waitForTimeout(700);
      await page.keyboard.type('session', { delay: 90 });
      await page.waitForTimeout(1500);
    });
    await shot('palette', page);
    await context.close();
  },
  async profile() {
    const { page, context } = await open({ projectId: null, home: false, profile: true, tab: 'overview' });
    await page.waitForTimeout(1200);
    await shot('profile', page);
    await context.close();
  },
  async hermes() {
    const { page, context } = await open({}, { storage: { 'ava.home.tab': 'hermes' } });
    await page.waitForTimeout(1000);
    await shot('hermes', page);
    await context.close();
  },
  async skills() {
    const { page, context } = await open(project('sample-checkout', 'skills'));
    await shot('skills', page);
    await context.close();
  },
  async mcp() {
    const { page, context } = await open(project('sample-checkout', 'mcp'));
    await shot('mcp', page);
    await context.close();
  },
  async light() {
    const { page, context } = await open(project('sample-checkout', 'tasks'), {
      width: 1680,
      height: 1000,
      scheme: 'light',
      storage: settings({ 'appearance.theme': 'light' }),
    });
    await shot('light', page);
    await context.close();
  },
};

for (const [name, job] of Object.entries(jobs)) {
  if (!wanted(name)) continue;
  try {
    await job();
  } catch (error) {
    console.error(`${name} failed: ${error.message}`);
  }
}
await browser.close();
stop();
process.exit(0);
