import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import Fastify from 'fastify';
import { Core, loadConfig } from '@claudio/core';
import { buildApp } from '../src/app.ts';
import { listenOn } from '../src/server.ts';

const here = dirname(fileURLToPath(import.meta.url));
const apiRoot = resolve(here, '..');
const dockerfile = readFileSync(resolve(here, '../../../docker/Dockerfile'), 'utf8');

async function wrapper() {
  const root = mkdtempSync(join(tmpdir(), 'claudio-pkg-'));
  const core = new Core(
    loadConfig({
      CLAUDE_BIN: '/nonexistent/claude',
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: join(root, 'data'),
    }),
  );
  const app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  return { core, app, root };
}

test('the CLI version is read without asking the registry, and the check route is a separate call', async () => {
  const { app } = await wrapper();
  const before = (await app.inject('/api/system/cli-version')).json();
  assert.equal(before.latest, null);
  assert.equal(before.checkedAt, null);
  assert.equal(before.updateAvailable, false);
  await app.close();
});

test('the Claudio release is read without asking GitHub, and the image says it is Docker', async () => {
  const { app, core } = await wrapper();
  const before = (await app.inject('/api/system/release')).json();
  assert.equal(before.current, core.version);
  assert.equal(before.latest, null);
  assert.equal(before.checkedAt, null);
  assert.equal(before.updateAvailable, false);
  assert.match(dockerfile, /^\s+CLAUDIO_DISTRIBUTION=docker( \\)?$/m);
  await app.close();
});

test('the image carries gh, glab and youtrack-app pinned, the two downloads checked against the vendors\' digests, and their sign-ins in /data', async () => {
  const { PROVIDER_HOME_ENV } = await import('@claudio/core');
  for (const arg of ['GH_VERSION', 'GLAB_VERSION', 'YOUTRACK_APP_VERSION']) {
    assert.match(dockerfile, new RegExp(`^ARG ${arg}=\\d+\\.\\d+\\.\\d+$`, 'm'), `${arg} is pinned`);
  }
  // The versions the host and tracker recordings were made with, or newer: an older CLI lacks flags
  // the adapters pass (docs/code-hosts.md)
  const version = (arg: string) => (dockerfile.match(new RegExp(`^ARG ${arg}=(\\d+)\\.(\\d+)\\.(\\d+)$`, 'm')) ?? []).slice(1).map(Number);
  const atLeast = (v: number[], min: number[]) => v.length === 3 && (v[0]! - min[0]! || v[1]! - min[1]! || v[2]! - min[2]!) >= 0;
  assert.ok(atLeast(version('GH_VERSION'), [2, 92, 0]), 'gh is 2.92.0 or newer');
  assert.ok(atLeast(version('GLAB_VERSION'), [1, 120, 0]), 'glab is 1.120.0 or newer');
  for (const [tool, arg] of [['gh', 'GH_SHA256'], ['glab', 'GLAB_SHA256']] as const) {
    assert.match(dockerfile, new RegExp(`^ARG ${arg}=[0-9a-f]{64}$`, 'm'), `${arg} is a pinned SHA-256`);
    assert.match(dockerfile, new RegExp(`echo "\\$\\{${arg}\\}  \\$\\{${tool}_tar\\}" \\| sha256sum -c -`), `${tool}'s tarball is checked`);
  }
  assert.match(dockerfile, /^RUN npm install -g @jetbrains\/youtrack-apps-tools@\$\{YOUTRACK_APP_VERSION\} \\$/m);
  assert.match(dockerfile, /gh --version && glab --version/);
  for (const name of ['GH_CONFIG_DIR', 'GLAB_CONFIG_DIR']) {
    assert.match(dockerfile, new RegExp(`^\\s+${name}=/data/provider-homes/`, 'm'), name);
    assert.ok((PROVIDER_HOME_ENV as readonly string[]).includes(name), `the server creates ${name} on a fresh volume`);
  }
  const compose = readFileSync(resolve(here, '../../../docker-compose.yml'), 'utf8');
  for (const arg of ['GH_VERSION', 'GH_SHA256', 'GLAB_VERSION', 'GLAB_SHA256', 'YOUTRACK_APP_VERSION']) {
    assert.match(compose, new RegExp(`^\\s+- ${arg}$`, 'm'), `compose passes ${arg}`);
  }
});

test('the storage report names the three folders, and says nothing is checked outside Docker', async () => {
  const { app } = await wrapper();
  const report = (await app.inject('/api/system/storage')).json();
  assert.equal(report.checked, false);
  assert.deepEqual(report.locations, []);
  assert.equal(report.atRisk, false);
  await app.close();
});

test('the image no longer installs claude-swap or uv, and no packaging file mounts its data', () => {
  assert.doesNotMatch(dockerfile, /claude-swap|cswap|uv-install/i);
  for (const file of ['docker-compose.yml', 'deploy/helm/claudio/templates/deployment.yaml', '.env.example']) {
    assert.doesNotMatch(readFileSync(resolve(here, '../../..', file), 'utf8'), /claude-swap|cswap/i, file);
  }
});

test('closing the server does not wait for a browser tab that is still listening to the event stream', async () => {
  const { app } = await wrapper();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as AddressInfo;
  await new Promise<void>((resolve) => {
    const req = get({ host: '127.0.0.1', port, path: '/api/events' }, (res) => {
      res.once('data', () => resolve());
      res.on('error', () => {});
    });
    req.on('error', () => {});
  });

  const closed = await Promise.race([app.close().then(() => 'closed'), new Promise((r) => setTimeout(() => r('hung'), 5000))]);
  assert.equal(closed, 'closed');
});

// The script is what turns "unhealthy" into a restart, so it is tested with a real process: the one
// this test started, found through the pid file, never by matching a command line.
test('the healthcheck ends the server only after the configured run of failed probes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-hc-'));
  const pidfile = join(dir, 'claudio.pid');
  const victim = spawn('sleep', ['300'], { stdio: 'ignore' });
  const exited = new Promise<string | null>((resolve) => victim.once('exit', (_code, signal) => resolve(signal)));
  writeFileSync(pidfile, String(victim.pid));

  const probe = () =>
    new Promise<number | null>((resolve) => {
      // A port nothing listens on: every probe fails
      const child = spawn(join(here, '../../../docker/healthcheck.sh'), [], {
        env: { ...process.env, PORT: '1', CLAUDIO_PID_FILE: pidfile, CLAUDIO_HEALTH_RESTART_AFTER: '2' },
        stdio: 'ignore',
      });
      child.once('exit', (code) => resolve(code));
    });

  try {
    assert.equal(await probe(), 1);
    assert.equal(victim.exitCode, null, 'one failed probe is not enough to restart');
    assert.equal(await probe(), 1);
    assert.equal(await exited, 'SIGTERM');
  } finally {
    victim.kill('SIGKILL');
  }
});

// The image ships one JavaScript file. These two tests are the contract between the bundle script,
// the Dockerfile and the healthcheck: each is useless if one of the others moves.
test('the image starts the compiled API instead of transpiling the source on every boot', () => {
  // The launcher is the server's parent: it starts /app/api.mjs, or a verified update that replaces it
  assert.match(dockerfile, /^CMD \["node", "\/app\/launcher\.mjs"\]$/m);
  // The entrypoint starts tailscaled and then becomes that command, so the server still gets the signal
  assert.match(dockerfile, /^ENTRYPOINT \["\/app\/entrypoint\.sh"\]$/m);
  assert.match(dockerfile, /^COPY --from=build .*\/app\/apps\/api\/dist\/api\.mjs \/app\/api\.mjs$/m);

  // Whatever the last stage does not carry cannot be part of the running image
  const runtimeStage = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
  assert.doesNotMatch(runtimeStage, /pnpm install/, 'node_modules belongs to the build stage');
  assert.doesNotMatch(runtimeStage, /^COPY (packages|apps)\b/m, 'the source tree belongs to the build stage');
});

test('the compiled API serves and stops on its own, with no source tree, node_modules or transpiler beside it', { timeout: 120_000 }, async () => {
  const bundler = spawn(process.execPath, [join(apiRoot, 'scripts/bundle.mjs')], { cwd: apiRoot, stdio: 'ignore' });
  assert.deepEqual(await once(bundler, 'exit'), [0, null], 'the bundle script must build both entrypoints');

  // A directory of its own, outside the monorepo: nothing can be resolved from a node_modules above it
  const dir = mkdtempSync(join(tmpdir(), 'claudio-bundle-'));
  const pidFile = join(dir, 'claudio.pid');
  copyFileSync(join(apiRoot, 'dist/api.mjs'), join(dir, 'api.mjs'));

  const server = spawn(process.execPath, ['api.mjs'], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      PORT: '0',
      HOST: '127.0.0.1',
      CLAUDE_BIN: '/nonexistent/claude',
      CLAUDE_CONFIG_DIR: join(dir, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(dir, 'workspace'),
      CLAUDIO_DATA_DIR: join(dir, 'data'),
      CLAUDIO_PID_FILE: pidFile,
      // No check means no call to the registry from a test
      CLAUDIO_CLI_UPDATE_CHECK: 'off',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stdout = server.stdout;
  const stderr = server.stderr;
  assert.ok(stdout && stderr);

  try {
    // The bound port is only known from the log line: this is the entrypoint the container starts,
    // and it announces nothing else
    const url = await new Promise<string>((done, fail) => {
      let log = '';
      const timer = setTimeout(() => fail(new Error(`the bundle never listened. Output:\n${log}`)), 60_000);
      const read = (chunk: Buffer) => {
        log += chunk.toString('utf8');
        const listening = /"msg":"Server listening at ([^"]+)"/.exec(log);
        if (!listening?.[1]) return;
        clearTimeout(timer);
        done(listening[1]);
      };
      stdout.on('data', read);
      stderr.on('data', read);
      server.once('exit', (code) => fail(new Error(`the bundle exited with ${code}. Output:\n${log}`)));
    });

    const health = await fetch(`${url}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(readFileSync(pidFile, 'utf8'), String(server.pid), 'the healthcheck signals the server through this file');

    const exited = once(server, 'exit');
    server.kill('SIGTERM');
    assert.deepEqual(await exited, [0, null], 'SIGTERM reaches the server itself now that no package manager stands in between');
    assert.equal(existsSync(pidFile), false, 'a server that stopped must not leave a pid file for the healthcheck to signal');
  } finally {
    // The server may still be writing its data dir when a failed assertion lands here: it is waited
    // for before the dir goes, or a loaded machine sees ENOTEMPTY (four runs of this file at once, CW-27).
    // Its exit is the last write: the gh and glab probes it started (HOME is this dir) are ended and
    // waited for by its shutdown, so none is left writing a config home here (core-shutdown.test.ts)
    if (server.exitCode === null && server.signalCode === null) {
      const gone = once(server, 'exit');
      server.kill('SIGKILL');
      await gone;
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('a port that is taken does not stop the server: it binds one the system picks', async (t) => {
  // The desktop shell remembers a port between launches, so the one it asks for may be gone
  const held = Fastify({ logger: false });
  await held.listen({ port: 0, host: '127.0.0.1' });
  const taken = (held.server.address() as AddressInfo).port;
  t.after(() => held.close());

  const app = Fastify({ logger: false });
  t.after(() => app.close());
  await listenOn(app, taken, '127.0.0.1');
  const bound = (app.server.address() as AddressInfo).port;

  assert.notEqual(bound, taken);
  assert.ok(bound > 0);
});

test('a listen that failed for any other reason is not retried away', async (t) => {
  const app = Fastify({ logger: false });
  t.after(() => app.close());
  // An address this machine does not have: retrying on port 0 would hide a real misconfiguration
  await assert.rejects(listenOn(app, 8787, '203.0.113.1'), (err: NodeJS.ErrnoException) => err.code !== 'EADDRINUSE');
});

// In the image the container sees neither the host's tailscale CLI nor its daemon, so the tunnel is
// offered only once the entrypoint started a tailscaled of the image's own and said so.
test('the image offers the tunnel only with a tailscaled of its own, and CLAUDIO_TUNNEL=off still wins', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'claudio-pkg-tunnel-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const build = (extra: Record<string, string>) =>
    new Core(
      loadConfig({
        CLAUDE_BIN: '/nonexistent/claude',
          CLAUDE_CONFIG_DIR: join(root, 'claude'),
        CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
        CLAUDIO_DATA_DIR: join(root, 'data'),
        // A guard that allows the tunnel, so the only thing refusing it is the switch
        CLAUDIO_AUTH_MODE: 'token',
        CLAUDIO_AUTH_TOKEN: 'packaging-test-token',
        CLAUDIO_DISTRIBUTION: 'docker',
        ...extra,
      }),
    );
  const headers = { authorization: 'Bearer packaging-test-token' };

  // One data dir, so each Core is shut down before the next opens it: two live Cores on one
  // database race on its migrations and its rows, and an unawaited shutdown closes it under the next
  const read = async <T>(extra: Record<string, string>, check: (core: Core) => T | Promise<T>): Promise<T> => {
    const core = build(extra);
    try {
      return await check(core);
    } finally {
      await core.shutdown();
    }
  };

  await read({}, async (closed) => {
    const app = await buildApp(closed, { logLevel: 'silent', webDist: join(root, 'no-ui') });
    try {
      assert.equal((await app.inject({ url: '/api/tunnel', headers })).json().enabled, false);
      const refused = await app.inject({ method: 'POST', url: '/api/tunnel/start', headers });
      assert.equal(refused.statusCode, 409);
      assert.match(refused.body, /CLAUDIO_TUNNEL/);
    } finally {
      await app.close();
    }
  });

  assert.equal(await read({ CLAUDIO_TUNNEL: 'on' }, (opened) => opened.tunnel.status().enabled), true);
  assert.deepEqual(
    await read({ CLAUDIO_TAILSCALE_MANAGED: '1' }, (managed) => [managed.tunnel.status().enabled, managed.tunnel.status().managed]),
    [true, true],
  );
  assert.equal(await read({ CLAUDIO_TAILSCALE_MANAGED: '1', CLAUDIO_TUNNEL: 'off' }, (off) => off.tunnel.status().enabled), false);
});

test('the compose file, the .env example and the chart all say how to turn the tunnel off', () => {
  const read = (path: string) => readFileSync(resolve(here, '../../..', path), 'utf8');
  // Compose hands .env to the container whole: documenting the variable there is what makes it reachable
  assert.match(read('docker-compose.yml'), /^\s+env_file: \.env$/m);
  assert.match(read('.env.example'), /^# CLAUDIO_TUNNEL=off$/m);

  const values = read('deploy/helm/claudio/values.yaml');
  assert.match(values, /^tunnel:\n {2}enabled: true$/m, 'the chart offers the tunnel as the image does');
  // Written whatever the value, so a release that says "off" is off even on an image that changed its default
  assert.match(read('deploy/helm/claudio/templates/deployment.yaml'), /- name: CLAUDIO_TUNNEL\n\s+value: \{\{ ternary "on" "off" \.Values\.tunnel\.enabled \| quote \}\}/);
});

// A container's network is the bridge or the cluster's, not the person's: the second listener stays
// off there unless someone writes CLAUDIO_LAN=on (docs/plans/lan-access.md, D2)
test('the image and the chart leave the LAN listener off, and the chart writes the switch whatever its value', () => {
  const read = (path: string) => readFileSync(resolve(here, '../../..', path), 'utf8');
  const dockerfile = read('docker/Dockerfile');
  assert.equal(dockerfile.match(/^\s+CLAUDIO_LAN=off \\$/gm)?.length, 2, 'both stages, runtime and headless');
  assert.match(read('deploy/helm/claudio/values.yaml'), /^lan:\n {2}enabled: false$/m);
  assert.match(read('deploy/helm/claudio/templates/deployment.yaml'), /- name: CLAUDIO_LAN\n\s+value: \{\{ ternary "on" "off" \.Values\.lan\.enabled \| quote \}\}/);
});

test('the chart\'s default image is the release this checkout is, so a plain helm install is not an old one', () => {
  const read = (path: string) => readFileSync(resolve(here, '../../..', path), 'utf8');
  const { version } = JSON.parse(read('package.json')) as { version: string };
  assert.match(read('deploy/helm/claudio/values.yaml'), new RegExp(`^  tag: "${version.replace(/\./g, '\\.')}" # x-release-please-version$`, 'm'));
  assert.ok((JSON.parse(read('release-please-config.json')) as { packages: Record<string, { 'extra-files': Array<{ path: string }> }> }).packages['.']?.['extra-files'].some((file) => file.path === 'deploy/helm/claudio/values.yaml'), 'release-please moves it');
});

test('the MCP server is bundled on its own, imports only node: built-ins, and the desktop package ships it beside server.mjs', { timeout: 120_000 }, async () => {
  const bundler = spawn(process.execPath, [join(apiRoot, 'scripts/bundle.mjs')], { cwd: apiRoot, stdio: 'ignore' });
  assert.deepEqual(await once(bundler, 'exit'), [0, null]);
  const bundle = readFileSync(join(apiRoot, 'dist/mcp.mjs'), 'utf8');
  const specifiers = [...bundle.matchAll(/^import\b[^\n]*?["']([^"']+)["'];?$/gm)].map((m) => m[1] ?? '');
  assert.deepEqual(specifiers.filter((s) => !s.startsWith('node:')), []);
  const builder = readFileSync(resolve(here, '../../desktop/electron-builder.yml'), 'utf8');
  assert.match(builder, /^\s+- server\.mjs\n\s+- mcp\.mjs\n\s+- guard\.mjs\n/m);
});

test('the guard program is bundled on its own, small, imports only node: built-ins, ships root-owned and read-only, and blocks git push', { timeout: 120_000 }, async (t) => {
  const bundler = spawn(process.execPath, [join(apiRoot, 'scripts/bundle.mjs')], { cwd: apiRoot, stdio: 'ignore' });
  assert.deepEqual(await once(bundler, 'exit'), [0, null]);
  const file = join(apiRoot, 'dist/guard.mjs');
  const bundle = readFileSync(file, 'utf8');
  assert.ok(statSync(file).size < 200 * 1024, 'guard.mjs is under 200 KiB');
  const specifiers = [...bundle.matchAll(/^import\b[^\n]*?["']([^"']+)["'];?$/gm)].map((m) => m[1] ?? '');
  assert.deepEqual(specifiers.filter((s) => !s.startsWith('node:')), []);

  assert.match(dockerfile, /^COPY --from=build --chown=root:root --chmod=0444 \/app\/apps\/api\/dist\/guard\.mjs \/app\/guard\.mjs$/m);

  // Run from a folder of its own, as the CLI runs it: a rules file, its hash, one hook input on stdin
  const dir = mkdtempSync(join(tmpdir(), 'claudio-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(file, join(dir, 'guard.mjs'));
  const work = join(dir, 'work');
  const rulesBytes = JSON.stringify({
    version: 1,
    mode: 'enforce',
    rules: ['integrity', 'push'],
    roots: [work],
    mainCheckout: null,
    hooksPathDir: null,
    dataDir: join(dir, 'data'),
    guardDir: join(dir, 'guards'),
    claudeConfigDirs: [],
    protectConfigs: [],
    knownSecretSha256: [],
    limits: { maxInputBytes: 16 * 1024 * 1024, maxScriptBytes: 1024 * 1024, maxFilesRead: 8, maxDepth: 4, deadlineMs: 3000 },
  });
  const rulesPath = join(dir, 'rules.json');
  writeFileSync(rulesPath, rulesBytes);
  const sha = createHash('sha256').update(rulesBytes).digest('hex');
  const run = async (command: string) => {
    const child = spawn(process.execPath, [join(dir, 'guard.mjs'), '--rules', rulesPath, '--sha256', sha, '--event', 'pre-tool-use'], { cwd: dir, env: { PATH: process.env.PATH }, stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', tool_use_id: 'tu1', tool_name: 'Bash', tool_input: { command }, cwd: work }));
    const [code] = (await once(child, 'exit')) as [number | null];
    return { code, stderr };
  };
  const blocked = await run('git push origin main');
  assert.equal(blocked.code, 2, blocked.stderr);
  assert.match(blocked.stderr, /claudio-guard\/1 block/);
  assert.equal((await run('ls')).code, 0);
});

test('the mesh daemon is in every artifact, where the core looks for it (docs/mesh-daemon.md, Packaging and CI)', () => {
  const repo = resolve(here, '../../..');
  const text = (path: string): string => readFileSync(join(repo, path), 'utf8');
  const bundle = text('apps/api/scripts/bundle.mjs');
  const builder = text('apps/desktop/electron-builder.yml');
  const desktop = text('.github/workflows/desktop.yml');
  const rust = text('.github/actions/mesh-rust/action.yml');

  // The bundle step stages it as dist/mesh/claudio-mesh with the execute bit: every artifact copies from there
  assert.match(bundle, /copyFileSync\(meshBin, join\(meshStaged, 'claudio-mesh'\)\)/);
  assert.match(bundle, /chmodSync\(join\(meshStaged, 'claudio-mesh'\), 0o755\)/);

  // The image: compiled in its own stage, copied after the bundle step (which clears dist/mesh), shipped as /app/mesh
  assert.match(dockerfile, /AS mesh\n/);
  assert.match(dockerfile, /cargo build --locked --profile dist [^\n]*\\\n[^\n]*\/out\/mesh\/claudio-mesh/);
  const copyIn = dockerfile.indexOf('COPY --from=mesh /out/mesh /app/apps/api/dist/mesh');
  assert.ok(copyIn > dockerfile.indexOf('pnpm --filter @claudio/api bundle'), 'the daemon is copied after the bundle step');
  assert.match(dockerfile, /\/app\/apps\/api\/dist\/mesh \/app\/mesh\n/);
  // The image and CI compile with the same Rust
  const pin = /RUST_VERSION: '([\d.]+)'/.exec(rust)?.[1];
  assert.ok(pin, 'the action names the toolchain');
  assert.ok(dockerfile.includes(`rust:${pin}-`), `the Dockerfile's mesh stage uses Rust ${pin}`);

  // The desktop app: <resources>/mesh, which is where the supervisor looks beside <resources>/server
  assert.match(builder, /- from: \.\.\/api\/dist\/mesh\n\s+to: mesh\n/);
  assert.match(desktop, /CLAUDIO_MESH_BIN: \$\{\{ github\.workspace \}\}\/mesh-artifact\/claudio-mesh/);
  assert.match(desktop, /test -x apps\/desktop\/release\/linux-unpacked\/resources\/mesh\/claudio-mesh/);
  assert.match(desktop, /dpkg-deb -c apps\/desktop\/release\/\*\.deb \| grep -E '[^']*resources\/mesh\/claudio-mesh\$'/);

  // The server bundle is cut from apps/api/dist, so the daemon rides in it (to `<version>/mesh` once unpacked)
  assert.match(text('apps/api/scripts/server-bundle.mjs'), /IMAGE_ONLY = new Set\(\['guard\.mjs', 'launcher\.mjs'\]\)/);
});
