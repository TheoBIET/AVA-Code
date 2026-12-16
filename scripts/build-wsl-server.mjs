// Builds AVA's server for WSL (apps/wsl-server) for Linux, static (musl, linked by rust-lld: no Linux toolchain
// needed), into apps/desktop/src-tauri/resources/wsl/, where the Windows build puts it inside the app (build.rs).
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = 'x86_64-unknown-linux-musl';
const targetDir = process.env.CARGO_TARGET_DIR ?? join(root, 'target');

execFileSync('rustup', ['target', 'add', target], { stdio: 'inherit' });
execFileSync('cargo', ['build', '--release', '-p', 'ava-wsl-server', '--target', target], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER: 'rust-lld' },
});
const out = join(root, 'apps/desktop/src-tauri/resources/wsl');
mkdirSync(out, { recursive: true });
copyFileSync(join(targetDir, target, 'release', 'ava-wsl-server'), join(out, 'ava-wsl-server'));
console.log(`ava-wsl-server → ${join(out, 'ava-wsl-server')}`);
