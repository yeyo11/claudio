import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { Agent, createServer, request as httpRequest, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test, { after, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ForwardClient, ForwardServer, apiFit, type ForwardInboundHandler, type ForwardInboundRequest } from '../src/mesh/forward.ts';
import { MeshError } from '../src/mesh/protocol.ts';
import { MeshService, type MeshServiceEvent } from '../src/mesh/service.ts';
import { MESH_BIN_ENV } from '../src/mesh/supervisor.ts';
import { SecretVault } from '../src/secret-vault.ts';
import { confirmEverySignature } from './mesh-confirm.ts';

/*
 * Forwarding through two real `claudio-mesh` daemons on loopback with relays off
 * (src/mesh/forward.ts, crates/claudio-mesh/src/forward.rs): A's core asks, B's core serves through
 * a `ForwardServer` whose handler answers a page, the claim, a large body, an event stream and a
 * WebSocket echo. Then B restarts and is reached again, and B is revoked and refused. Latency is
 * measured against the same page asked directly of a local HTTP server, and printed as
 * diagnostics (`TIMING …`) for docs/reports/mesh-forwarding.md.
 *
 * The binary: CLAUDIO_MESH_TEST_BIN, then CLAUDIO_MESH_BIN, else `cargo build` when cargo is on the
 * PATH, else a local build newer than the crate's sources. In CI (Sluice's gates set CI too) only a
 * given binary runs it: a cold build outlasts the per-file timeout, and a build another gate left in
 * the worktree must not decide what a gate runs (the `mesh-daemon` gate hands the binary over).
 */

const CRATE = resolve(fileURLToPath(new URL('../../../crates/claudio-mesh', import.meta.url)));
const LOCAL_BIN = join(CRATE, 'target', 'debug', 'claudio-mesh');
const BUILD_TIMEOUT_MS = 12 * 60_000;

function newestSource(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestSource(path) : statSync(path).mtimeMs);
  }
  return newest;
}

/** A local build is used only when no source changed since: an older one may lack forwarding */
function freshLocalBuild(): boolean {
  return existsSync(LOCAL_BIN) && statSync(LOCAL_BIN).mtimeMs >= Math.max(newestSource(join(CRATE, 'src')), statSync(join(CRATE, 'Cargo.toml')).mtimeMs);
}

function daemonBinary(): { bin: string; build: boolean } | { skip: string } {
  const given = process.env.CLAUDIO_MESH_TEST_BIN || process.env[MESH_BIN_ENV];
  if (given) return { bin: given, build: false };
  const probe = spawnSync('cargo', ['--version'], { encoding: 'utf8' });
  const cargo = !probe.error && probe.status === 0;
  if (process.env.CI) return { skip: `CI builds no claudio-mesh binary; set CLAUDIO_MESH_TEST_BIN or ${MESH_BIN_ENV} to run this` };
  if (cargo) return { bin: LOCAL_BIN, build: true };
  return freshLocalBuild() ? { bin: LOCAL_BIN, build: false } : { skip: 'cargo is not on the PATH and no fresh local build of claudio-mesh exists' };
}

const found = daemonBinary();
const scratch = mkdtempSync(join(tmpdir(), 'mfd-'));
const services: MeshService[] = [];
const servers: ForwardServer[] = [];
// The daemons stop before their directories go (see mesh-daemon.test.ts)
after(async () => {
  for (const s of servers) s.stop();
  await Promise.all(services.map((s) => s.stop()));
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
});

async function until<T>(what: string, probe: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

function device(name: string, bin: string, secretKey = randomBytes(32).toString('hex')): { service: MeshService; vault: SecretVault; secretKey: string; events: MeshServiceEvent[] } {
  const dataDir = join(scratch, name);
  const vault = new SecretVault({ dataDir, secretKey });
  const service = new MeshService({ dataDir: join(dataDir, 'mesh'), vault, binPath: bin, args: ['--bind', '127.0.0.1:0', '--relay', 'off'], deviceName: name });
  const events: MeshServiceEvent[] = [];
  service.on((event) => events.push(event));
  confirmEverySignature((listener) => service.on(listener), (id) => service.approveSignature(id));
  services.push(service);
  return { service, vault, secretKey, events };
}

const PAGE = JSON.stringify({ name: 'claudio', apiVersion: 1 });
let openStreams = 0;

/** What B's core serves, through the mesh and (for the baseline) directly */
const handler: ForwardInboundHandler = {
  async http(req: ForwardInboundRequest, reply) {
    const path = req.path.split('?')[0];
    if (path === '/api/meta') {
      reply.head(200, { 'content-type': 'application/json' });
      reply.end(PAGE);
    } else if (path === '/api/whoami') {
      reply.head(200, { 'content-type': 'application/json' });
      reply.end(JSON.stringify({ from: req.from, actor: req.actor, headers: req.headers }));
    } else if (path === '/api/echo') {
      const body = Buffer.concat(await req.body.toArray());
      reply.head(200, { 'content-type': 'application/octet-stream' });
      reply.end(body);
    } else if (path === '/api/events') {
      const n = Number(new URLSearchParams(req.path.split('?')[1] ?? '').get('n') ?? Infinity);
      reply.head(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      openStreams += 1;
      try {
        for (let i = 0; i < n && !reply.closed; i += 1) {
          await reply.write(`id: ${i}\ndata: ${JSON.stringify({ i, at: Date.now() })}\n\n`);
          await new Promise((r) => setTimeout(r, 20));
        }
        reply.end();
      } catch {
        // The asker left mid-write
      } finally {
        openStreams -= 1;
      }
    } else {
      reply.head(404, { 'content-type': 'text/plain' });
      reply.end('not found');
    }
  },
  socket(req, upgrade) {
    if (req.path !== '/api/terminal') return upgrade.refuse(404);
    const ws = upgrade.accept();
    ws.onMessage((data) => ws.send(data));
  },
};

function serve(service: MeshService): ForwardServer {
  const server = new ForwardServer({ socketPath: service.socketPath, handler });
  server.start();
  servers.push(server);
  return server;
}

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.round((sorted.length - 1) * p)] ?? NaN;
}

function timing(t: TestContext, name: string, ms: number): void {
  t.diagnostic(`TIMING ${name} ${ms.toFixed(3)}`);
}

const reasonOf = (reason: string) => (error: unknown) => error instanceof MeshError && error.reason === reason;

test('a page, a large body, an event stream and a WebSocket through two daemons; a restart; a revocation', { timeout: BUILD_TIMEOUT_MS + 180_000, ...('skip' in found ? { skip: found.skip } : {}) }, async (t) => {
  if (!('bin' in found)) return;
  if (found.build) {
    const built = spawnSync('cargo', ['build', '--quiet', '--manifest-path', join(CRATE, 'Cargo.toml')], { encoding: 'utf8', timeout: BUILD_TIMEOUT_MS });
    assert.equal(built.status, 0, `cargo build failed: ${built.error?.message ?? ''}\n${built.stderr}`);
  }

  // A creates the person; B enrols by the code A shows
  const a = device('A', found.bin);
  a.service.start();
  await a.service.ready();
  await a.service.createPerson('Jose', 'A');
  const qr = await until('A to show its QR payload', async () => (await a.service.identity()).qr);
  const b = device('B', found.bin);
  b.service.start();
  await b.service.ready();
  await a.service.enrolOpen();
  const started = await b.service.enrolStart(qr, 'B');
  await until('the request on A', () => a.events.find((e) => e.event === 'enrol.request' && e.params.device === started.deviceId));
  await a.service.enrolApprove(started.deviceId, started.code);
  const bId = started.deviceId;
  const aId = (await a.service.identity()).deviceId ?? '';
  await until('B online on A', async () => (await a.service.presence()).some((p) => p.device === bId && p.online));

  // B's core serves; its range reaches A with the heartbeat
  const bServer = serve(b.service);
  await until('B serving', () => bServer.serving);
  const range = await until('B\'s range on A', async () => (await a.service.presence()).find((p) => p.device === bId)?.apiVersion);
  assert.equal(apiFit(range), 'ok');
  const client = new ForwardClient({ socketPath: a.service.socketPath });

  // A page
  const page = await client.request(bId, { path: '/api/meta' });
  assert.equal(page.status, 200);
  assert.equal(page.deviceName, 'B');
  assert.equal(page.headers['content-type'], 'application/json');
  assert.equal(Buffer.concat(await page.body.toArray()).toString(), PAGE);

  // The claim: who asked, as B's daemon vouches, and only the headers that may travel
  const who = await client.request(bId, { path: '/api/whoami', headers: { authorization: 'Bearer owner', cookie: 's=1', 'x-claudio-device': 'forged', accept: 'application/json' } });
  const claim = JSON.parse(Buffer.concat(await who.body.toArray()).toString()) as { from: { device: string; deviceName: string; person: string }; actor: string; headers: Record<string, string> };
  assert.equal(claim.from.device, aId);
  assert.equal(claim.from.deviceName, 'A');
  assert.equal(claim.actor, `device:${aId}`);
  assert.deepEqual(claim.headers, { accept: 'application/json' });

  // Latency: the same page through the two daemons, and asked directly of a local HTTP server
  const direct: Server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(PAGE);
  });
  await new Promise<void>((r) => direct.listen(0, '127.0.0.1', r));
  const port = (direct.address() as { port: number }).port;
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const directGet = (): Promise<void> =>
    new Promise((resolveGet, reject) => {
      httpRequest({ host: '127.0.0.1', port, path: '/api/meta', agent }, (res) => {
        res.resume();
        res.on('end', () => resolveGet());
      }).on('error', reject).end();
    });
  const forwardedGet = async (): Promise<void> => {
    const res = await client.request(bId, { path: '/api/meta' });
    await res.body.toArray();
  };
  for (let i = 0; i < 20; i += 1) {
    await directGet();
    await forwardedGet();
  }
  const sample = async (fn: () => Promise<void>): Promise<number[]> => {
    const out: number[] = [];
    for (let i = 0; i < 300; i += 1) {
      const t0 = performance.now();
      await fn();
      out.push(performance.now() - t0);
    }
    return out;
  };
  const directMs = await sample(directGet);
  const forwardedMs = await sample(forwardedGet);
  agent.destroy();
  direct.close();
  timing(t, 'direct local HTTP p50', percentile(directMs, 0.5));
  timing(t, 'direct local HTTP p90', percentile(directMs, 0.9));
  timing(t, 'forwarded p50', percentile(forwardedMs, 0.5));
  timing(t, 'forwarded p90', percentile(forwardedMs, 0.9));
  timing(t, 'added at the median', percentile(forwardedMs, 0.5) - percentile(directMs, 0.5));

  // A large body both ways
  const big = randomBytes(16 * 1024 * 1024);
  const t0 = performance.now();
  const echoed = await client.request(bId, { method: 'POST', path: '/api/echo', headers: { 'content-type': 'application/octet-stream' }, body: big });
  const back = Buffer.concat(await echoed.body.toArray());
  timing(t, '16 MiB up and back', performance.now() - t0);
  assert.ok(back.equals(big), 'the body came back whole');

  // An event stream, as B's core writes it
  const opened = performance.now();
  const events = await client.request(bId, { path: '/api/events?n=10', headers: { accept: 'text/event-stream' } });
  assert.equal(events.headers['content-type'], 'text/event-stream');
  let text = '';
  let first = 0;
  for await (const chunk of events.body) {
    first ||= performance.now() - opened;
    text += String(chunk);
  }
  timing(t, 'event stream: open to first event', first);
  assert.equal(text.match(/^id: /gm)?.length, 10);

  // A WebSocket echo
  const ws = await client.socket(bId, { path: '/api/terminal' });
  const got: string[] = [];
  ws.onMessage((data) => got.push(String(data)));
  const rtts: number[] = [];
  for (let i = 0; i < 50; i += 1) {
    const sent = performance.now();
    ws.send(`ls ${i}\r`);
    await until('the echo', () => got.length === i + 1, 5_000);
    rtts.push(performance.now() - sent);
  }
  timing(t, 'websocket echo p50', percentile(rtts, 0.5));
  assert.equal(got[49], 'ls 49\r');
  const closed = new Promise<number>((r) => ws.onClose((code) => r(code)));
  ws.close(1000, 'bye');
  assert.equal(await closed, 1000);
  await assert.rejects(client.socket(bId, { path: '/api/nope' }), reasonOf('not-upgraded'));

  // B's core restarts: while it is off a request is refused at once; then B is reached again
  bServer.stop();
  await b.service.stop();
  await until('B offline on A', async () => !(await a.service.presence()).find((p) => p.device === bId)?.online);
  const off = performance.now();
  await assert.rejects(client.request(bId, { path: '/api/meta' }), reasonOf('device-offline'));
  timing(t, 'device-offline answered', performance.now() - off);
  const back2 = performance.now();
  const b2 = device('B', found.bin, b.secretKey);
  b2.service.start();
  await b2.service.ready();
  const b2Server = serve(b2.service);
  const again = await until('B answering again', async () => {
    try {
      const res = await client.request(bId, { path: '/api/meta' });
      return Buffer.concat(await res.body.toArray()).toString();
    } catch {
      return null;
    }
  });
  timing(t, 'restarted core answering again', performance.now() - back2);
  assert.equal(again, PAGE);
  assert.ok(b2Server.serving);

  // B is revoked: a stream it serves ends, and nobody forwards to it any more
  const stream = await client.request(bId, { path: '/api/events' });
  const reader = stream.body[Symbol.asyncIterator]();
  await reader.next();
  assert.equal(openStreams, 1);
  await a.service.revoke(bId, 'lost');
  await assert.rejects(
    (async () => {
      for (;;) if ((await reader.next()).done) break;
    })(),
    (error: unknown) => error instanceof MeshError,
  );
  await until('B\'s core to stop streaming', () => openStreams === 0);
  await assert.rejects(client.request(bId, { path: '/api/meta' }), reasonOf('device-revoked'));
  const bClient = new ForwardClient({ socketPath: b2.service.socketPath });
  await until('B to know it was revoked', async () => (await b2.service.identity()).state === 'revoked');
  await assert.rejects(bClient.request(aId, { path: '/api/meta' }), reasonOf('not-enrolled'));
});
