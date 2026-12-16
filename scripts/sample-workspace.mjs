#!/usr/bin/env node
// Makes a folder of a dozen small git repositories in nested groups, as a company keeps them, to open in AVA with
// "Open an existing folder…" and for the Rust tests (`repos.rs`).
// Usage: pnpm sample:workspace <path>
//
// <path>/workspace   the folder to open: clones in groups (products/shop/web, platform/infra/k8s/charts…), an
//                    `acme.code-workspace`, a clone without a remote, and what must not count as a clone: a
//                    `node_modules` one, a hidden one, one too deep, a worktree.
// <path>/remotes     their remotes, bare repositories on this Mac: a deleted clone can be cloned back.
// <path>/extras      a clone outside the folder that only the `.code-workspace` lists.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const target = process.argv[2];
if (!target) {
  console.error('usage: node scripts/sample-workspace.mjs <path>');
  process.exit(2);
}
const root = resolve(target);
if (existsSync(root) && readdirSync(root).length > 0) {
  console.error(`${root} is not empty: choose a new folder.`);
  process.exit(1);
}
const workspace = join(root, 'workspace');
const remotes = join(root, 'remotes');

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Halden',
  GIT_AUTHOR_EMAIL: 'dev@halden.example',
  GIT_COMMITTER_NAME: 'Halden',
  GIT_COMMITTER_EMAIL: 'dev@halden.example',
  // The user's own git config (signing, hooks, templates) stays out of it.
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });

/** A repository at `dir` with a README and a package.json, one commit; pushed to a bare remote when `remote` is set. */
function repo(dir, { remote, name = dir.split('/').pop() } = {}) {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '--quiet', '-b', 'main');
  writeFileSync(join(dir, 'README.md'), `# ${name}\n\nPart of the Halden sample workspace.\n`);
  writeFileSync(
    join(dir, 'package.json'),
    `${JSON.stringify({ name: `@halden/${name}`, version: '0.1.0', private: true }, null, 2)}\n`,
  );
  git(dir, 'add', '.');
  git(dir, 'commit', '--quiet', '-m', 'first commit');
  if (remote) {
    const bare = join(remotes, `${remote}.git`);
    mkdirSync(dirname(bare), { recursive: true });
    execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', bare], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    git(dir, 'remote', 'add', 'origin', bare);
    git(dir, 'push', '--quiet', '-u', 'origin', 'main');
  }
}

// The clones, in groups of any depth; each pushes to a bare remote of the same layout.
const clones = [
  'products/shop/web',
  'products/shop/api',
  'products/shop/mobile',
  'products/billing/api',
  'products/billing/worker',
  'services/notifications',
  'libs/ui',
  'libs/auth-sdk',
  'platform/infra/terraform',
  'platform/infra/k8s/charts',
];
for (const place of clones) repo(join(workspace, place), { remote: place, name: place.replaceAll('/', '-') });
// A clone with no remote: a service all the same.
repo(join(workspace, 'docs/handbook'));
// Outside the folder, listed by the .code-workspace only.
repo(join(root, 'extras/design-tokens'), { remote: 'extras/design-tokens' });

// Not clones of the project: dependencies, a hidden folder, one too deep, a worktree of the web clone.
repo(join(workspace, 'node_modules/left-pad'));
repo(join(workspace, '.cache/scratch'));
repo(join(workspace, 'archive/2019/q3/old/legacy-site'));
git(join(workspace, 'products/shop/web'), 'worktree', 'add', '--quiet', join(workspace, 'products/shop/web-hotfix'));

// VS Code's file: comments and trailing commas, names for some folders.
writeFileSync(
  join(workspace, 'acme.code-workspace'),
  `{
  // The repositories the team opens together.
  "folders": [
    { "path": "products/shop/web", "name": "Shop web" },
    { "path": "products/shop/api" },
    { "path": "../extras/design-tokens", "name": "Design tokens" },
  ],
  "settings": {},
}
`,
);

console.log(`Sample workspace: ${workspace}`);
console.log(`${clones.length + 2} repositories (one outside, listed by acme.code-workspace), remotes in ${remotes}`);
