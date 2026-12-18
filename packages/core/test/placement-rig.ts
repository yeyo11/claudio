import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, MESH_SETTINGS_FILE, type CoreConfig } from '../src/index.ts';
import type { FakeDevice, FakeMesh } from './mesh-fake-pair.ts';

/*
 * What the placement tests share (packages/core/test/placement-devices.test.ts,
 * apps/api/test/mesh-placement.test.ts): a bare repository standing in for the project's remote,
 * a clone of it per device, and a core's config for a device behind a fake mesh daemon with the
 * fake CLI, so a task really runs, commits and travels through the remote.
 */

export const FAKE_CLAUDE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));

export const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe', encoding: 'utf8' }).trim();

/** A bare repository with one commit on `main`, as the project's origin */
export function bareRemote(dir: string): string {
  const remote = join(dir, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  const seed = join(dir, 'seed');
  execFileSync('git', ['clone', '-q', remote, seed], { stdio: 'pipe' });
  identity(seed);
  writeFileSync(join(seed, 'README.md'), 'project\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'initial');
  git(seed, 'push', '-q', 'origin', 'HEAD:main');
  return remote;
}

function identity(repo: string): void {
  git(repo, 'config', 'user.name', 'Someone');
  git(repo, 'config', 'user.email', 'someone@example.com');
}

/** A device's own clone of the remote */
export function cloneOf(remote: string, dir: string): string {
  execFileSync('git', ['clone', '-q', remote, dir], { stdio: 'pipe' });
  identity(dir);
  return dir;
}

/** A core's config for `device`, behind its fake daemon, running the fake CLI with the default account signed in */
export function deviceConfig(root: string, mesh: FakeMesh, device: FakeDevice): CoreConfig {
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, MESH_SETTINGS_FILE), JSON.stringify({ binPath: mesh.binFor(device) }));
  // Guards refuse a program writable by the group, which a checkout under a umask of 002 is
  writeFileSync(join(dataDir, 'guards.json'), `${JSON.stringify({ automated: false })}\n`);
  const config = loadConfig({
    CLAUDE_BIN: FAKE_CLAUDE,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
    CLAUDIO_DATA_DIR: dataDir,
    CLAUDIO_SECRET_KEY: randomBytes(32).toString('hex'),
  });
  mkdirSync(config.configDir, { recursive: true });
  writeFileSync(join(config.configDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'test-access', refreshToken: 'test-refresh' } }));
  return config;
}

export async function until<T>(what: string, probe: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}${last ? `: ${String(last)}` : ''}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
