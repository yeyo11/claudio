import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import test, { after, before } from 'node:test';
import { WebSocket } from 'ws';
import type { FastifyInstance } from 'fastify';
import { API_VERSION } from '@claudio/shared';
import type { DeviceAutoUpdateView, MyDevice, Terminal, TerminalTicket, MyDevicesChats, MyDevicesNotifications, MyDevicesOrchestrations, MyDevicesUpdate } from '@claudio/shared';
import { Core, loadConfig, MESH_SETTINGS_FILE, MeshError, type ForwardClient } from '@claudio/core';
import { fakeMesh, type FakeDevice } from '../../../packages/core/test/mesh-fake-pair.ts';
import { buildApp } from '../src/app.ts';
import { seesSignIns } from '../src/routes/events.ts';
import { askHere, InProcessClaimStore, mountHost } from '../src/routes/forwarded.ts';

/*
 * The device gateway through two whole cores (docs/mesh-devices.md): A and B each run behind a fake
 * `claudio-mesh` daemon (packages/core/test/mesh-fake-pair.ts) that forwards to the other's as the
 * real daemons do. C is a device of the person that is off, D one that is on with a range no web of
 * today speaks. Both cores ask for the owner's token, so whatever reaches B without B's token got
 * there as the daemon's claim, `device:<A>`.
 */

const scratch = mkdtempSync(join(tmpdir(), 'mesh-devices-'));
const mesh = fakeMesh(scratch, ['A', 'B', 'C', 'D']);
const [A, B, C, D] = mesh.devices as [FakeDevice, FakeDevice, FakeDevice, FakeDevice];

interface Wrapper {
  app: FastifyInstance;
  core: Core;
  token: string;
  call(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; json: () => unknown; payload: string; headers: Record<string, unknown> }>;
}

const wrappers: Wrapper[] = [];
after(async () => {
  for (const { app, core } of wrappers) {
    await app.close();
    await core.shutdown();
  }
  rmSync(scratch, { recursive: true, force: true });
});

async function until<T>(what: string, probe: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function wrapper(device: FakeDevice): Promise<Wrapper> {
  const root = join(scratch, device.name);
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, MESH_SETTINGS_FILE), JSON.stringify({ binPath: mesh.binFor(device) }));
  const core = new Core(
    loadConfig({
      CLAUDE_BIN: '/nonexistent/claude',
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: dataDir,
      CLAUDIO_SECRET_KEY: randomBytes(32).toString('hex'),
    }),
  );
  // An injected request has no socket for the peer check to find, which `mode: none` refuses on
  // the person key's routes (security.ts, PERSON_KEY_ROUTES): this process is the person here
  core.terminals.peer.check = () => 'not-agent';
  const app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
  await app.ready();
  const created = await app.inject({ method: 'POST', url: '/api/security/token', payload: '{}', headers: { 'content-type': 'application/json' } });
  const token = created.json<{ token: string }>().token;
  await app.inject({ method: 'PUT', url: '/api/security/auth', payload: JSON.stringify({ mode: 'token' }), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } });
  const w: Wrapper = {
    app,
    core,
    token,
    call: async (method, url, body, headers = {}) => {
      const res = await app.inject({
        method: method as 'GET',
        url,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
      });
      return { status: res.statusCode, json: () => res.json(), payload: res.payload, headers: res.headers };
    },
  };
  wrappers.push(w);
  return w;
}

let a: Wrapper;
let b: Wrapper;

before(async () => {
  a = await wrapper(A);
  b = await wrapper(B);
  mesh.phantom(D, { current: API_VERSION + 5, min: API_VERSION + 1 });
  // Both cores run their daemon and serve the other
  await until('B serving, as A sees it', async () => {
    const res = await a.call('GET', '/api/me/devices');
    return res.status === 200 && (res.json() as MyDevice[]).find((d) => d.device === B.device)?.serves;
  });
});

test('GET /me/devices lists this device first, then each other with its presence, range and whether it serves', async () => {
  const devices = (await a.call('GET', '/api/me/devices')).json() as MyDevice[];
  assert.deepEqual(
    devices.map((d) => [d.name, d.self, d.online, d.serves, d.fit]),
    [
      ['A', true, true, true, 'ok'],
      ['B', false, true, true, 'ok'],
      ['C', false, false, false, 'unknown'],
      ['D', false, true, true, 'this-too-old'],
    ],
  );
  assert.equal(devices[1]?.apiVersion?.current, API_VERSION);
});

test("a forwarded write acts on the other device as device:<id>, without that device's token, and its audit names the device", async () => {
  const created = await a.call('POST', `/api/forward/${B.device}/api/projects`, { name: 'made-from-A' });
  assert.equal(created.status, 201, created.payload);
  assert.equal(created.headers['x-content-type-options'], 'nosniff');
  assert.equal(created.headers['set-cookie'], undefined);
  const projects = (await b.call('GET', '/api/projects')).json() as Array<{ name: string }>;
  assert.ok(projects.some((p) => p.name === 'made-from-A'), 'the project is on B');
  const audit = (await b.call('GET', '/api/audit')).json() as { entries: Array<{ actor: string; path: string; method: string }> };
  const line = audit.entries.find((e) => e.method === 'POST' && e.path === '/api/projects');
  assert.equal(line?.actor, `device:${A.device}`);
});

test("a forwarded request reads the other device's lists, and A's credential never reaches B", async () => {
  const chats = await a.call('GET', `/api/forward/${B.device}/api/chats?token=${a.token}`);
  assert.equal(chats.status, 200);
  assert.deepEqual(chats.json(), []);
  // B's own sign-in is not A's: B's token on the entry is refused by A's guard, so nothing of it is relayed
  const withB = await a.app.inject({ method: 'GET', url: `/api/forward/${B.device}/api/chats`, headers: { authorization: `Bearer ${b.token}` } });
  assert.equal(withB.statusCode, 401);
});

test("routes that manage the person's identity, devices or keys are refused to a forwarded request, reads of who it is allowed", async () => {
  for (const [method, path, body] of [
    ['POST', '/api/devices/enrol/open', {}],
    ['DELETE', `/api/devices/${A.device}`, undefined],
    ['PATCH', `/api/devices/${A.device}`, { name: 'x' }],
    ['POST', '/api/me/recovery-file', { passphrase: 'correct horse battery staple' }],
    ['PUT', '/api/me/settings', { relay: 'off' }],
    // The relay's token never changes from another device: a stolen one would point this one elsewhere
    ['PUT', '/api/me/settings', { relayToken: 'from-another-device' }],
    ['PUT', '/api/me/profile/switches', { plugins: false }],
    ['GET', '/api/devices/enrol/pending', undefined],
    ['GET', '/api/me/devices', undefined],
    ['POST', '/api/me/devices/update', undefined],
    ['GET', '/api/me/devices/update', undefined],
    ['GET', '/api/me/devices/auto-update', undefined],
    ['PUT', '/api/me/devices/auto-update', { enabled: true }],
    // The person confirms a signature with the person key on that device, never from another one
    ['GET', '/api/me/signatures', undefined],
    ['POST', `/api/me/signatures/${'a'.repeat(32)}/approve`, undefined],
    ['POST', `/api/me/signatures/${'a'.repeat(32)}/deny`, undefined],
  ] as const) {
    const res = await a.call(method, `/api/forward/${B.device}${path}`, body);
    assert.equal(res.status, 403, `${method} ${path}: ${res.payload}`);
    assert.equal((res.json() as { code: string }).code, 'forward.device-forbidden', `${method} ${path}`);
  }
  const me = await a.call('GET', `/api/forward/${B.device}/api/me`);
  assert.equal(me.status, 200);
  assert.equal((me.json() as { identity: { deviceId: string } }).identity.deviceId, B.device);
});

test('the path stays under /api, one hop only, and every refusal of the daemons has its own status and code', async () => {
  const code = async (method: string, url: string): Promise<[number, string]> => {
    const res = await a.call(method, url);
    return [res.status, (res.json() as { code: string }).code];
  };
  assert.deepEqual(await code('GET', `/api/forward/${B.device}/api/forward/${A.device}/api/me`), [403, 'forward.one-hop']);
  assert.deepEqual(await code('GET', `/api/forward/${B.device}/api/servers`), [403, 'forward.one-hop']);
  assert.deepEqual(await code('GET', `/api/forward/${B.device}/api/chats%2F..%2Fsecurity`), [400, 'forward.path-refused']);
  assert.deepEqual(await code('GET', `/api/forward/${B.device}/web/index.html`), [400, 'forward.path-refused']);
  assert.deepEqual(await code('GET', `/api/forward/${A.device}/api/me`), [400, 'forward.self']);
  assert.deepEqual(await code('GET', `/api/forward/${'e'.repeat(64)}/api/me`), [404, 'forward.no-such-device']);
  assert.deepEqual(await code('GET', `/api/forward/${C.device}/api/me`), [409, 'forward.device-offline']);
  const mismatch = await a.call('GET', `/api/forward/${D.device}/api/me`);
  assert.equal(mismatch.status, 409);
  assert.deepEqual([(mismatch.json() as { code: string }).code, (mismatch.json() as { update: string }).update], ['forward.version-mismatch', 'this']);
});

test('the views gather every device that is on, tag each item with its device, and report the others without waiting', async () => {
  await b.call('POST', '/api/projects', { name: 'on-b' });
  const started = Date.now();
  const chats = (await a.call('GET', '/api/me/devices/chats')).json() as MyDevicesChats;
  assert.ok(Date.now() - started < 4_000, 'an off device is not waited on');
  assert.deepEqual(
    chats.devices.map((d) => [d.name, d.status, d.update]),
    [
      ['A', 'ok', null],
      ['B', 'ok', null],
      ['C', 'off', null],
      ['D', 'version-mismatch', 'this'],
    ],
  );
  assert.deepEqual(chats.items, []);
  const orchestrations = (await a.call('GET', '/api/me/devices/orchestrations')).json() as MyDevicesOrchestrations;
  assert.deepEqual(orchestrations.devices.map((d) => d.status), ['ok', 'ok', 'off', 'version-mismatch']);
  const waiting = (await a.call('GET', '/api/me/devices/notifications')).json() as MyDevicesNotifications;
  assert.deepEqual(waiting.devices.map((d) => d.status), ['ok', 'ok', 'off', 'version-mismatch']);
  assert.equal((await a.call('GET', '/api/me/devices/chats?state=bogus')).status, 400);
});

test('update all my devices asks each device that is on through its own update routes and says what each did', async () => {
  const res = await a.call('POST', '/api/me/devices/update');
  assert.equal(res.status, 200, res.payload);
  const update = res.json() as MyDevicesUpdate;
  // Source installs: neither the server bundle nor the desktop package updates them, and each says so
  assert.deepEqual(
    update.devices.map((d) => [d.name, d.outcome, d.code]),
    [
      ['A', 'unsupported', 'update.not-docker'],
      ['B', 'unsupported', 'update.not-docker'],
      ['C', 'off', null],
      ['D', 'version-mismatch', 'forward.version-mismatch'],
    ],
  );
  assert.equal(update.version, a.core.identity.meta.version);
});

test('GET /me/devices/update plans the update the POST would run and changes nothing', async () => {
  const res = await a.call('GET', '/api/me/devices/update');
  assert.equal(res.status, 200, res.payload);
  const plan = res.json() as MyDevicesUpdate;
  assert.equal(plan.version, a.core.identity.meta.version);
  const real = (await a.call('POST', '/api/me/devices/update')).json() as MyDevicesUpdate;
  assert.deepEqual(plan, real, 'the plan says what each device would do');
  assert.equal((await a.call('GET', `/api/forward/${B.device}/api/me/devices/update`)).status, 403, 'a device is not reached through another');
});

test("the keep-up-to-date setting is the person's: off by default, validated, and answered as one view with the last runs", async () => {
  const first = (await a.call('GET', '/api/me/devices/auto-update')).json() as DeviceAutoUpdateView;
  assert.deepEqual(first, { settings: { enabled: false }, nextRunMs: null, runs: [] });

  for (const body of [{ enabled: 'yes' }, { frequency: 1 }, []]) {
    const refused = await a.call('PUT', '/api/me/devices/auto-update', body);
    assert.equal(refused.status, 400, JSON.stringify(body));
    assert.equal((refused.json() as { code: string }).code, 'device-auto-update.bad-request');
  }

  const on = await a.call('PUT', '/api/me/devices/auto-update', { enabled: true });
  assert.equal(on.status, 200, on.payload);
  const view = on.json() as DeviceAutoUpdateView;
  assert.equal(view.settings.enabled, true);
  assert.ok(typeof view.nextRunMs === 'number' && view.nextRunMs > Date.now(), 'the first run is armed');
  assert.deepEqual(view.runs, []);
  assert.deepEqual(((await a.call('GET', '/api/me/devices/auto-update')).json() as DeviceAutoUpdateView).settings, { enabled: true });

  const run = a.core.deviceAutoUpdate.runs.add({ atMs: 5, version: '1.0.0', skipped: 'mesh-unavailable', devices: [] });
  const listed = ((await a.call('GET', '/api/me/devices/auto-update')).json() as DeviceAutoUpdateView).runs;
  assert.deepEqual(listed, [run]);

  const off = (await a.call('PUT', '/api/me/devices/auto-update', { enabled: false })).json() as DeviceAutoUpdateView;
  assert.deepEqual([off.settings.enabled, off.nextRunMs], [false, null], 'off cancels the timer');
});

test("a chat's token cannot read or change the keep-up-to-date setting", async () => {
  const token = a.core.security.chatTokens.mint('chat-42');
  for (const [method, payload] of [['GET', undefined], ['PUT', '{"enabled":true}'], ['GET', undefined]] as const) {
    const res = await a.app.inject({
      method,
      url: '/api/me/devices/auto-update',
      remoteAddress: '127.0.0.1',
      ...(payload === undefined ? {} : { payload }),
      headers: { host: '127.0.0.1:34331', 'content-type': 'application/json', authorization: `Bearer ${token}` },
    });
    assert.equal(res.statusCode, 403, `${method}: ${res.payload}`);
    assert.equal(res.json<{ code: string }>().code, 'chat-forbidden');
  }
  const plan = await a.app.inject({ method: 'GET', url: '/api/me/devices/update', remoteAddress: '127.0.0.1', headers: { host: '127.0.0.1:34331', authorization: `Bearer ${token}` } });
  assert.equal(plan.statusCode, 403);
});

test('a socket through the gateway opens only with a ticket the entry saw minted', async () => {
  if (!a.app.server.listening) await a.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = a.app.server.address() as AddressInfo;
  const page = `http://127.0.0.1:${String(port)}`;
  const forged = new WebSocket(`ws://127.0.0.1:${String(port)}/api/forward/${B.device}/api/terminals/t1/socket?ticket=forged`, { origin: page });
  const status = await new Promise<number>((resolve) => {
    forged.once('open', () => resolve(101));
    forged.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    forged.once('error', () => resolve(0));
  });
  forged.terminate();
  assert.equal(status, 401);
});

test('an event stream comes through the gateway as the device writes it', async () => {
  if (!a.app.server.listening) await a.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = a.app.server.address() as AddressInfo;
  const first = await new Promise<string>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: `/api/forward/${B.device}/api/events?token=${a.token}`, headers: { accept: 'text/event-stream' } }, (res) => {
      assert.equal(res.statusCode, 200);
      assert.match(String(res.headers['content-type']), /text\/event-stream/);
      res.once('data', (chunk: Buffer) => {
        resolve(chunk.toString('utf8'));
        req.destroy();
      });
    });
    req.on('error', reject);
    req.end();
  });
  assert.match(first, /stream\.hello/, "B's own stream greets through the gateway");
});

test("a terminal socket on the other device opens through the gateway with a ticket minted through it, and the device's own gate decides", async (t) => {
  await b.core.terminals.updateSettings({ enabled: true, remote: 'any' });
  const project = ((await b.call('POST', '/api/projects', { name: 'shell-here' })).json() as { id: string }).id;
  const opened = await a.call('POST', `/api/forward/${B.device}/api/terminals`, { projectId: project });
  if (opened.status === 409 && /pty-missing|not available/.test(opened.payload)) return t.skip('node-pty cannot load here');
  assert.equal(opened.status, 201, opened.payload);
  const terminal = opened.json() as Terminal;
  if (!a.app.server.listening) await a.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = a.app.server.address() as AddressInfo;
  const page = `http://127.0.0.1:${String(port)}`;
  const minted = await a.call('POST', `/api/forward/${B.device}/api/terminals/${terminal.id}/ticket`, undefined, { origin: page, host: `127.0.0.1:${String(port)}` });
  assert.equal(minted.status, 200, minted.payload);
  const { ticket } = minted.json() as TerminalTicket;
  // A plain GET that names an upgrade it is not making spends nothing and opens nothing
  for (const headers of [{ upgrade: 'websocket' }, { upgrade: 'websocket', connection: 'upgrade' }] as Array<Record<string, string>>) {
    const named = await a.call('GET', `/api/forward/${B.device}/api/terminals/${terminal.id}/socket?ticket=${ticket}`, undefined, { ...headers, origin: page, host: `127.0.0.1:${String(port)}` });
    assert.notEqual(named.status, 101);
    assert.equal((named.json() as { code: string }).code, 'forward.not-an-upgrade', named.payload);
  }
  const socket = new WebSocket(`ws://127.0.0.1:${String(port)}/api/forward/${B.device}/api/terminals/${terminal.id}/socket?ticket=${ticket}`, { origin: page });
  t.after(() => socket.terminate());
  const hello = await new Promise<{ type: string }>((resolve, reject) => {
    socket.on('message', (data: Buffer, binary: boolean) => {
      if (!binary) resolve(JSON.parse(data.toString('utf8')) as { type: string });
    });
    socket.once('unexpected-response', (_req, res) => reject(new Error(`refused with ${String(res.statusCode)}`)));
    socket.once('error', reject);
  });
  assert.equal(hello.type, 'hello');
  // Spent: the same ticket opens nothing twice
  const again = new WebSocket(`ws://127.0.0.1:${String(port)}/api/forward/${B.device}/api/terminals/${terminal.id}/socket?ticket=${ticket}`, { origin: page });
  t.after(() => again.terminate());
  const status = await new Promise<number>((resolve) => {
    again.once('open', () => resolve(101));
    again.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    again.once('error', () => resolve(0));
  });
  assert.equal(status, 401);
});

test("a forwarded request never touches the other device's credentials, auth, network exposure or terminal policy", async () => {
  for (const [method, path, body] of [
    ['POST', '/api/security/token', {}],
    ['PUT', '/api/security/auth', { mode: 'none' }],
    ['PUT', '/api/security/auth', { readOnly: false }],
    ['POST', '/api/security/allowed-hosts/claim', {}],
    ['PUT', '/api/lan/settings', { bind: 'all' }],
    ['PUT', '/api/tunnel/settings', {}],
    ['PUT', '/api/terminal/settings', { remote: 'any' }],
    ['PUT', '/api/settings/app', { allowedHosts: ['evil.example'] }],
    ['PUT', '/api/settings/guards', {}],
    ['DELETE', '/api/auth/credentials', undefined],
    ['POST', '/api/accounts/token', { token: 'x' }],
  ] as const) {
    const res = await a.call(method, `/api/forward/${B.device}${path}`, body);
    assert.equal(res.status, 403, `${method} ${path}: ${res.payload}`);
    assert.equal((res.json() as { code: string }).code, 'forward.device-forbidden', `${method} ${path}`);
  }
  assert.equal(b.core.security.mode, 'token', "B's auth is as it was");
  assert.equal(seesSignIns(`device:${A.device}`), false, "another device's stream never carries a sign-in's URL or code");
  assert.equal(seesSignIns('token:1'), true);
});

test("read-only on the other device binds a forwarded request whole, its own exceptions included", async () => {
  assert.equal((await b.call('PUT', '/api/security/auth', { readOnly: true })).status, 200);
  try {
    const write = await a.call('POST', `/api/forward/${B.device}/api/projects`, { name: 'while-read-only' });
    assert.equal(write.status, 405, write.payload);
    const answer = await a.call('POST', `/api/forward/${B.device}/api/chats/c1/permissions/r1`, { behavior: 'allow' });
    assert.equal(answer.status, 405, answer.payload);
  } finally {
    await b.call('PUT', '/api/security/auth', { readOnly: false });
  }
});

test("another device's reads of accounts and transcripts are in the audit, with the device", async () => {
  assert.equal((await a.call('GET', `/api/forward/${B.device}/api/accounts`)).status, 200);
  const audit = (await b.call('GET', '/api/audit')).json() as { entries: Array<{ actor: string; path: string; method: string }> };
  assert.ok(audit.entries.some((e) => e.method === 'GET' && e.path === '/api/accounts' && e.actor === `device:${A.device}`), JSON.stringify(audit.entries.slice(0, 3)));
});

test('each device is mounted on its own origin, so what one was handed opens nothing for another', () => {
  const one = mountHost(`device:${A.device}`);
  const other = mountHost(`device:${C.device}`);
  assert.notEqual(one, other);
  assert.ok(one.endsWith('.claudio-mesh.invalid') && one.includes(A.device.slice(0, 32)));
  assert.doesNotThrow(() => new URL(`http://${one}`));
});

test("this device's part of a view is read only up to its cap, and gives up when the view does", async () => {
  const claims = new InProcessClaimStore();
  await assert.rejects(askHere(a.app, claims, 'token:x', { method: 'GET', path: '/api/chats', signal: new AbortController().signal, maxBytes: 4 }), /larger than the view reads/);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(askHere(a.app, claims, 'token:x', { method: 'GET', path: '/api/chats', signal: abort.signal, maxBytes: 1024 }));
});

test('with authentication off, this device reaches no other device and gathers nothing from them', async () => {
  assert.equal((await a.call('PUT', '/api/security/auth', { mode: 'none' })).status, 200);
  try {
    for (const [method, url] of [
      ['GET', `/api/forward/${B.device}/api/chats`],
      ['POST', `/api/forward/${B.device}/api/projects`],
      ['GET', '/api/me/devices/chats'],
      ['GET', '/api/me/devices/notifications'],
      ['POST', '/api/me/devices/update'],
      ['GET', '/api/me/devices/update'],
    ] as const) {
      const res = await a.app.inject({ method, url, headers: { host: 'localhost' }, ...(method === 'POST' ? { payload: '{}', headers: { host: 'localhost', 'content-type': 'application/json' } } : {}) });
      assert.equal(res.statusCode, 403, `${method} ${url}: ${res.payload}`);
      assert.equal(res.json<{ code: string }>().code, 'forward.needs-auth', `${method} ${url}`);
    }
  } finally {
    assert.equal((await a.app.inject({ method: 'PUT', url: '/api/security/auth', payload: JSON.stringify({ mode: 'token' }), headers: { host: 'localhost', 'content-type': 'application/json' } })).statusCode, 200);
  }
});

test("a page whose connection to the device is lost on the way is asked once more, and a second loss is refused naming the device, never sent in half", async (t) => {
  // What the daemon says when the connection to B goes away under an answer: the head and half the page came
  const real = a.core.mesh.forwardClient;
  t.after(() => {
    a.core.mesh.forwardClient = real;
  });
  let asked = 0;
  let losses = 0;
  a.core.mesh.forwardClient = () =>
    ({
      request: (device: string, init: { path: string }) => {
        asked += 1;
        const lost = asked <= losses;
        const body = new Readable({ read: () => undefined });
        body.push(lost ? '{"half":' : JSON.stringify({ path: init.path }));
        if (lost) setImmediate(() => body.destroy(new MeshError('connection-lost', "the connection to the device was lost before its answer's end")));
        else body.push(null);
        return Promise.resolve({ device, deviceName: 'B', via: 'relay', slow: true, status: 200, headers: { 'content-type': 'application/json' }, body });
      },
    }) as unknown as ForwardClient;

  losses = 1;
  const again = await a.call('GET', `/api/forward/${B.device}/api/projects`);
  assert.equal(again.status, 200);
  assert.deepEqual(again.json(), { path: '/api/projects' });
  assert.equal(asked, 2, 'asked once more');

  asked = 0;
  losses = 2;
  const refused = await a.call('GET', `/api/forward/${B.device}/api/projects`);
  assert.equal(refused.status, 502);
  const body = refused.json() as { code: string; error: string };
  assert.equal(body.code, 'forward.connection-lost');
  assert.match(body.error, /^B: /, 'the refusal names the device');
  assert.equal(asked, 2, 'only once more');
});

test('a device whose core stopped serving is refused as not serving, at once', async () => {
  b.core.mesh.serveForwarded(null);
  await until('B no longer serving', async () => ((await a.call('GET', '/api/me/devices')).json() as MyDevice[]).find((d) => d.device === B.device)?.serves === false);
  const res = await a.call('GET', `/api/forward/${B.device}/api/me`);
  assert.equal(res.status, 409);
  assert.equal((res.json() as { code: string }).code, 'forward.not-serving');
  const chats = (await a.call('GET', '/api/me/devices/chats')).json() as MyDevicesChats;
  assert.deepEqual(chats.devices[1]?.error?.code, 'forward.not-serving');
});
