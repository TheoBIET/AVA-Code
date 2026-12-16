#!/usr/bin/env node
// A Grafana, its PostgreSQL and a Prometheus in Docker, to try AVA's monitoring pages and run the ignored tests that
// drive them (`fixtures/monitoring/README.md`).
// Usage: pnpm monitoring:stack up | down | seed
//
// up     starts the stack (or keeps it), seeds the database again (its times are relative to now), and makes two of
//        Grafana's service accounts, an Admin's and a Viewer's, with a new token each. What AVA needs to connect is
//        written to fixtures/monitoring/.stack.env (not committed) and printed.
// seed   seeds the database again.
// down   stops the stack and removes its containers, network and volumes.
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'apps/desktop/src-tauri/fixtures/monitoring');
const compose = join(dir, 'compose.yaml');
const envFile = join(dir, '.stack.env');
const grafana = 'http://127.0.0.1:53000';
const admin = `Basic ${Buffer.from('admin:ava-admin').toString('base64')}`;

function docker(args, input) {
  return execFileSync('docker', args, {
    stdio: input === undefined ? 'inherit' : ['pipe', 'inherit', 'inherit'],
    input,
  });
}

function seed() {
  console.log('Seeding the archive database…');
  docker(
    ['exec', '-i', 'ava-test-postgres', 'psql', '-q', '-U', 'postgres', '-d', 'archive', '-v', 'ON_ERROR_STOP=1'],
    readFileSync(join(dir, 'postgres/seed.sql')),
  );
}

async function api(method, path, body) {
  const response = await fetch(`${grafana}${path}`, {
    method,
    headers: { Authorization: admin, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

/** A service account of `role` (made once), and a new token of its own. */
async function token(name, role) {
  const found = await api('GET', `/api/serviceaccounts/search?query=${encodeURIComponent(name)}`);
  let account = found.serviceAccounts.find((a) => a.name === name);
  account ??= await api('POST', '/api/serviceaccounts', { name, role, isDisabled: false });
  const made = await api('POST', `/api/serviceaccounts/${account.id}/tokens`, { name: `${name}-${Date.now()}` });
  return made.key;
}

async function up() {
  docker(['compose', '-f', compose, 'up', '-d', '--wait']);
  seed();
  const adminToken = await token('ava-admin', 'Admin');
  const viewerToken = await token('ava-viewer', 'Viewer');
  const env = {
    AVA_GRAFANA_URL: grafana,
    AVA_GRAFANA_ADMIN_TOKEN: adminToken,
    AVA_GRAFANA_VIEWER_TOKEN: viewerToken,
    AVA_GRAFANA_DASHBOARD: 'archive-ops',
    AVA_PG_HOST: '127.0.0.1',
    AVA_PG_PORT: '55433',
    AVA_PG_DATABASE: 'archive',
    AVA_PG_USER: 'ava_reader',
    AVA_PG_PASSWORD: 'ava-reader',
    AVA_PROMETHEUS_URL: 'http://127.0.0.1:59090',
  };
  writeFileSync(
    envFile,
    `${Object.entries(env)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n')}\n`,
  );
  console.log(`
The stack is up. In AVA, Settings › the project › Data sources:
  Grafana     ${grafana} (admin / ava-admin)
              Admin token   ${adminToken}
              Viewer token  ${viewerToken}
  PostgreSQL  127.0.0.1:55433, database archive, user ava_reader, password ava-reader, TLS disable
  Prometheus  http://127.0.0.1:59090
Dashboard: ${grafana}/d/archive-ops (its JSON: Export › Export as JSON, or /api/dashboards/uid/archive-ops).
Written to ${envFile} for the ignored tests: cargo test -- --ignored monitoring_stack`);
}

function down() {
  docker(['compose', '-f', compose, 'down', '-v', '--remove-orphans']);
  rmSync(envFile, { force: true });
}

const command = process.argv[2];
if (command === 'up') await up();
else if (command === 'down') down();
else if (command === 'seed') seed();
else {
  console.error('usage: pnpm monitoring:stack up | down | seed');
  process.exit(2);
}
