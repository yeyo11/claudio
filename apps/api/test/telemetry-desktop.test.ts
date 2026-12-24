import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Core, loadConfig, TelemetryReports } from '@claudio/core';
import { DesktopTelemetry, serverEnded, stderrOf } from '../../desktop/src/telemetry.ts';
import { fakeIngest } from '../../../packages/core/test/fake-ingest.ts';
import { collectSourceFacts } from '../../../packages/telemetry/scripts/source-facts.mjs';
import { CANARIES, leaked } from '../../../packages/telemetry/test/canaries.ts';
import { buildApp } from '../src/app.ts';

// The desktop's reports all the way out: spooled by the shell or its daemon, handed to a real server
// with the desktop credential, rebuilt there and received by a fake ingest (docs/plans/telemetry.md).

const SECRET = 'a-per-launch-secret-of-32-random-bytes';
// The service reads the process's own environment, and CI (where these run) would force `off`
for (const name of ['CI', 'CONTINUOUS_INTEGRATION', 'GITHUB_ACTIONS', 'DO_NOT_TRACK', 'CLAUDIO_TELEMETRY']) delete process.env[name];
process.env.CLAUDIO_LAUNCHER = 'desktop';
const ingest = await fakeIngest();
process.env.CLAUDIO_TELEMETRY_DSN = ingest.dsn;

const root = mkdtempSync(join(tmpdir(), 'claudio-telemetry-desktop-'));
after(async () => {
  await ingest.close();
  rmSync(root, { recursive: true, force: true });
});

test("a guarded server takes the desktop's reports with its credential, and only Claudio's own wording leaves", async (t) => {
  const dataDir = join(root, 'data');
  const core = new Core(
    loadConfig({ CLAUDE_BIN: '/nonexistent/claude', CLAUDE_CONFIG_DIR: join(root, 'claude'), CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'), CLAUDIO_DATA_DIR: dataDir, CLAUDIO_DESKTOP_TOKEN: SECRET }),
  );
  const app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  t.after(async () => {
    await app.close();
    await core.shutdown();
  });
  const telemetryReports = new TelemetryReports({ telemetry: core.telemetry, dataDir, identity: { component: 'server', distribution: 'desktop', shell: '0.24.0' }, facts: await collectSourceFacts() });
  Object.assign(core, { telemetryReports });
  await app.inject({ method: 'POST', url: '/api/security/token', payload: {} });
  assert.equal((await app.inject({ method: 'PUT', url: '/api/security/auth', payload: { mode: 'token' } })).statusCode, 200);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });

  const desktop = new DesktopTelemetry({ dataDir, version: '0.24.0', component: 'desktop-daemon', roots: [root], env: () => ({}), log: () => undefined });
  const planted = CANARIES.map((canary) => `cannot open ${canary.text}`);
  await desktop.report(serverEnded({ code: 1, ready: true, crashes: 1 }), { area: 'launcher', level: 'fatal', output: stderrOf(`The server exited with code 1.\n\n${planted.join('\n')}`) });
  await desktop.report(new TypeError(CANARIES.map((canary) => canary.text).join(' ')));
  await desktop.flush({ origin, headers: { authorization: `Bearer ${SECRET}` } });
  await telemetryReports.settled();
  await telemetryReports.flush();

  const received = ingest.received.map((one) => one.payload as unknown as { tags: Record<string, unknown>; release: string; exception: { values: { type: string; code?: string; value: string }[] } });
  // The server reports for itself too (a slow start under a loaded machine): count the desktop's own
  const events = received.filter((event) => event.tags.component === 'desktop-daemon');
  assert.equal(events.length, 2);
  const death = events.find((event) => event.tags.code === 'desktop.server-exit');
  assert.ok(death);
  assert.equal(death.release, 'claudio@0.24.0');
  assert.equal(death.tags.component, 'desktop-daemon');
  assert.equal(death.exception.values.at(-1)?.type, 'DesktopServerError');
  assert.equal(death.exception.values.at(-1)?.value, 'the server stopped unexpectedly 1 times in ten minutes, last with code 1');
  // Whatever reached the ingest, the server's own included, carries none of them
  const out = JSON.stringify(received);
  for (const canary of CANARIES) assert.deepEqual(leaked(out, canary), [], canary.kind);
});
