import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { MeshRpcClient } from '../src/mesh/client.ts';
import { MeshError, type MeshEvent } from '../src/mesh/protocol.ts';

/*
 * The mesh daemon's JSON-RPC client (docs/mesh-daemon.md, "The core side") against a fake socket
 * server that speaks the daemon's line protocol: calls and their errors, events, timeouts, and a
 * connection that drops and comes back.
 */

const scratch = mkdtempSync(join(tmpdir(), 'mesh-client-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let sockets = 0;

/** A whole `identity.status` answer: the client checks the shape of what the daemon answers */
function statusOf(state: string): Record<string, unknown> {
  return { state, deviceId: null, deviceName: null, person: null, personName: null, holdsPersonKey: false, addrs: [], relay: null, qr: null, enrol: { state: 'idle' }, holdsProfileKey: false };
}

interface Request {
  id?: number;
  method: string;
  params: unknown;
}

/** A server that answers each request with `answer`'s value, or nothing when it returns undefined */
class FakeDaemon {
  readonly path = join(scratch, `d${++sockets}.sock`);
  readonly requests: Request[] = [];
  readonly connections = new Set<Socket>();
  private server: Server | null = null;

  constructor(private readonly answer: (req: Request, socket: Socket) => unknown) {}

  listen(): Promise<void> {
    const server = createServer((socket) => {
      this.connections.add(socket);
      socket.on('close', () => this.connections.delete(socket));
      socket.setEncoding('utf8');
      let buffer = '';
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        let nl = buffer.indexOf('\n');
        while (nl >= 0) {
          const req = JSON.parse(buffer.slice(0, nl)) as Request;
          buffer = buffer.slice(nl + 1);
          this.requests.push(req);
          const out = req.method === 'events.subscribe' ? { jsonrpc: '2.0', id: req.id, result: {} } : this.answer(req, socket);
          if (out !== undefined) socket.write(`${JSON.stringify(out)}\n`);
          nl = buffer.indexOf('\n');
        }
      });
    });
    this.server = server;
    return new Promise((resolve) => server.listen(this.path, resolve));
  }

  send(socket: Socket, message: unknown): void {
    socket.write(`${JSON.stringify(message)}\n`);
  }

  /** Drops every connection, the server keeps listening */
  drop(): void {
    for (const socket of this.connections) socket.destroy();
  }

  close(): Promise<void> {
    this.drop();
    const server = this.server;
    this.server = null;
    return new Promise((resolve) => (server ? server.close(() => resolve()) : resolve()));
  }
}

async function until(what: string, probe: () => boolean, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('a call gets its result, and an application error keeps its reason', async (t) => {
  const daemon = new FakeDaemon((req) => {
    if (req.method === 'identity.status') return { jsonrpc: '2.0', id: req.id, result: statusOf('new') };
    if (req.method === 'devices.revoke') return { jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'no person key here', data: { reason: 'no-person-key' } } };
    if (req.method === 'devices.rename') return { jsonrpc: '2.0', id: req.id, error: { code: -32602, message: 'name: empty' } };
    return { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'unknown method' } };
  });
  await daemon.listen();
  const client = new MeshRpcClient({ socketPath: daemon.path });
  t.after(async () => {
    client.stop();
    await daemon.close();
  });
  client.start();
  await client.waitConnected(5_000);
  assert.equal(daemon.requests[0]?.method, 'events.subscribe', 'the event stream is subscribed first');

  const status = await client.call('identity.status', {});
  assert.equal(status.state, 'new');

  await assert.rejects(client.call('devices.revoke', { device: 'ab' }), (error: unknown) => error instanceof MeshError && error.reason === 'no-person-key' && error.code === -32000);
  await assert.rejects(client.call('devices.rename', { device: 'ab', name: '' }), (error: unknown) => error instanceof MeshError && error.reason === 'bad-params');
  await assert.rejects(client.call('presence.list', {}), (error: unknown) => error instanceof MeshError && error.reason === 'rpc' && error.code === -32601);

  // A notification carries no id and gets no answer
  client.notify('presence.ping', { device: 'ab' });
  await until('the notification', () => daemon.requests.some((r) => r.method === 'presence.ping'));
  assert.equal(daemon.requests.find((r) => r.method === 'presence.ping')?.id, undefined);
});

test('events reach the handler, unknown ones do not, and answers arriving out of order match their calls', async (t) => {
  const events: MeshEvent[] = [];
  let first: { socket: Socket; id: number } | null = null;
  const daemon = new FakeDaemon((req, socket) => {
    if (req.method === 'presence.list' && !first) {
      first = { socket, id: req.id ?? 0 };
      return undefined;
    }
    return { jsonrpc: '2.0', id: req.id, result: { rttMs: 1.5 } };
  });
  await daemon.listen();
  const client = new MeshRpcClient({ socketPath: daemon.path, onEvent: (e) => events.push(e) });
  t.after(async () => {
    client.stop();
    await daemon.close();
  });
  client.start();
  await client.waitConnected(5_000);

  const slow = client.call('presence.list', {});
  await until('the first call', () => first !== null);
  const fast = await client.call('presence.ping', { device: 'ab' });
  assert.equal(fast.rttMs, 1.5);
  const held = first as { socket: Socket; id: number } | null;
  assert.ok(held);
  daemon.send(held.socket, { jsonrpc: '2.0', id: held.id, result: { devices: [] } });
  assert.deepEqual(await slow, { devices: [] });

  const [socket] = daemon.connections;
  assert.ok(socket);
  // Two events in one write, one split across two writes
  socket.write(
    `${JSON.stringify({ jsonrpc: '2.0', method: 'presence.online', params: { device: 'b', name: 'B' } })}\n${JSON.stringify({ jsonrpc: '2.0', method: 'something.new', params: {} })}\n{"jsonrpc":"2.0","method":"enrol`,
  );
  socket.write(`.failed","params":{"reason":"denied"}}\n`);
  await until('the events', () => events.length >= 2);
  assert.deepEqual(events, [
    { event: 'presence.online', params: { device: 'b', name: 'B' } },
    { event: 'enrol.failed', params: { reason: 'denied' } },
  ]);
});

test('a call without an answer times out; a call while disconnected fails at once', async (t) => {
  const daemon = new FakeDaemon(() => undefined);
  await daemon.listen();
  const client = new MeshRpcClient({ socketPath: daemon.path });
  t.after(async () => {
    client.stop();
    await daemon.close();
  });
  await assert.rejects(client.call('identity.status', {}), (error: unknown) => error instanceof MeshError && error.reason === 'disconnected');
  client.start();
  await client.waitConnected(5_000);
  await assert.rejects(client.call('identity.status', {}, { timeoutMs: 50 }), (error: unknown) => error instanceof MeshError && error.reason === 'timeout');
});

test('a dropped connection fails the calls in flight, is dialled again and subscribed again', async (t) => {
  let connects = 0;
  let disconnects = 0;
  const daemon = new FakeDaemon((req) => (req.method === 'identity.status' ? { jsonrpc: '2.0', id: req.id, result: statusOf('enrolled') } : undefined));
  await daemon.listen();
  const client = new MeshRpcClient({
    socketPath: daemon.path,
    reconnectDelayMs: () => 20,
    onConnect: () => (connects += 1),
    onDisconnect: () => (disconnects += 1),
  });
  t.after(async () => {
    client.stop();
    await daemon.close();
  });
  client.start();
  await client.waitConnected(5_000);
  assert.equal(connects, 1);

  const inFlight = client.call('presence.list', {});
  await until('the request', () => daemon.requests.some((r) => r.method === 'presence.list'));
  daemon.drop();
  await assert.rejects(inFlight, (error: unknown) => error instanceof MeshError && error.reason === 'disconnected');
  await until('the reconnection', () => connects === 2);
  assert.equal(disconnects, 1);
  assert.equal(daemon.requests.filter((r) => r.method === 'events.subscribe').length, 2);
  assert.equal((await client.call('identity.status', {})).state, 'enrolled');

  // The daemon gone for a while (a restart): the client keeps dialling the same socket
  await daemon.close();
  await until('the disconnection', () => !client.connected);
  await new Promise((r) => setTimeout(r, 100));
  await daemon.listen();
  await client.waitConnected(5_000);
  assert.equal(connects, 3);

  // Stopped, it dials no more
  client.stop();
  const before = daemon.requests.length;
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(client.connected, false);
  assert.equal(daemon.requests.length, before);
});

test('an answer or an event whose shape is not the protocol\'s is refused, not passed on as typed', async (t) => {
  const events: MeshEvent[] = [];
  const daemon = new FakeDaemon((req) => {
    if (req.method === 'identity.status') return { jsonrpc: '2.0', id: req.id, result: { state: 'enrolled' } };
    if (req.method === 'presence.ping') return { jsonrpc: '2.0', id: req.id, result: { rttMs: 'fast' } };
    if (req.method === 'presence.list') return { jsonrpc: '2.0', id: req.id, result: { devices: [{ device: 'b', name: 'B', online: 'yes' }] } };
    return { jsonrpc: '2.0', id: req.id, result: {} };
  });
  await daemon.listen();
  const client = new MeshRpcClient({ socketPath: daemon.path, onEvent: (e) => events.push(e) });
  t.after(async () => {
    client.stop();
    await daemon.close();
  });
  client.start();
  await client.waitConnected(5_000);
  const badAnswer = (error: unknown): boolean => error instanceof MeshError && error.reason === 'bad-answer';
  await assert.rejects(client.call('identity.status', {}), badAnswer);
  await assert.rejects(client.call('presence.ping', { device: 'b' }), badAnswer);
  await assert.rejects(client.call('presence.list', {}), badAnswer);
  assert.deepEqual(await client.call('devices.rename', { device: 'b', name: 'B' }), {});

  const [socket] = daemon.connections;
  assert.ok(socket);
  daemon.send(socket, { jsonrpc: '2.0', method: 'presence.online', params: { device: 'b' } });
  daemon.send(socket, { jsonrpc: '2.0', method: 'enrol.request', params: { device: 'c', name: 7, address: null, expiresMs: 1 } });
  daemon.send(socket, { jsonrpc: '2.0', method: 'signing.pending', params: { id: 'x', kind: 'revoke', summary: 7, data: {}, atMs: 1, expiresMs: 2 } });
  daemon.send(socket, { jsonrpc: '2.0', method: 'devices.changed' });
  daemon.send(socket, { jsonrpc: '2.0', method: 'enrol.request', params: { device: 'c', name: 'C', address: null, expiresMs: 1 } });
  await until('the well-formed events', () => events.length >= 2);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(events, [
    { event: 'devices.changed', params: {} },
    { event: 'enrol.request', params: { device: 'c', name: 'C', address: null, expiresMs: 1 } },
  ]);
});

test('a socket that another user owns is never written to: the keys would go to them', async (t) => {
  const daemon = new FakeDaemon((req) => ({ jsonrpc: '2.0', id: req.id, result: statusOf('locked') }));
  await daemon.listen();
  const refusals: string[] = [];
  const uid = process.getuid?.();
  if (uid === undefined) return t.skip('no uids on this platform');
  const client = new MeshRpcClient({ socketPath: daemon.path, expectedUid: uid + 1, reconnectDelayMs: () => 20, onRefusedSocket: (m) => refusals.push(m) });
  t.after(async () => {
    client.stop();
    await daemon.close();
  });
  client.start();
  await until('a refusal', () => refusals.length >= 2);
  assert.match(refusals[0] ?? '', /owned by uid/);
  assert.equal(client.connected, false);
  assert.deepEqual(daemon.requests, [], 'not even the subscription was sent');
  await assert.rejects(client.call('identity.load', { deviceKey: 'ab' }), (error: unknown) => error instanceof MeshError && error.reason === 'disconnected');
  assert.deepEqual(daemon.requests, []);
});

test('waitConnected times out when nothing listens', async () => {
  const client = new MeshRpcClient({ socketPath: join(scratch, 'nobody.sock'), reconnectDelayMs: () => 10 });
  client.start();
  try {
    await assert.rejects(client.waitConnected(100), (error: unknown) => error instanceof MeshError && error.reason === 'timeout');
  } finally {
    client.stop();
  }
});
