// Fails when the committed frame agent (src-tauri/resources/frame-agent.js) is not what its sources build to.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'vite';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = mkdtempSync(join(tmpdir(), 'ava-frame-agent-'));
try {
  process.env.FRAME_AGENT_OUT = out;
  await build({ root: app, configFile: join(app, 'vite.frame-agent.config.ts'), logLevel: 'error' });
  const built = readFileSync(join(out, 'frame-agent.js'));
  const committed = readFileSync(join(app, 'src-tauri/resources/frame-agent.js'));
  if (!built.equals(committed)) {
    console.error('frame-agent.js is stale: run pnpm --filter @ava/desktop build:frame-agent');
    process.exitCode = 1;
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
