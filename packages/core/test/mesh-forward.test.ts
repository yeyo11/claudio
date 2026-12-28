import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { API_VERSION, API_VERSION_MIN } from '@claudio/shared';
import { CapacityReporter, readCapacity } from '../src/mesh/capacity.ts';
import { FRAME, FrameDecoder, MAX_DATA, encodeFrame, encodeJsonFrame, type Frame } from '../src/mesh/forward-frames.ts';
import { ForwardClient, ForwardServer, apiFit, deviceActor, isDeviceActor, retryWhenLost, type ForwardInboundRequest } from '../src/mesh/forward.ts';
import { MeshError, type MeshCapacityReading } from '../src/mesh/protocol.ts';

/*
 * The core's side of forwarding (src/mesh/forward.ts) against a fake daemon on a Unix socket: the
 * tunnel frames, `forward.open` and its refusals, a body both ways, an error frame inside an
 * answer, an asker that leaves, a WebSocket, and `forward.serve` / `forward.accept` handing a
 * request to the handler the routes mount. The real daemons are in mesh-forward-daemon.test.ts.
 */

const scratch = mkdtempSync(join(tmpdir(), 'mfwd-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let n = 0;
// A server's close() waits for its open connections (the accepted WebSocket stays up), so the
// fakes drop theirs when the file ends, or the process never exits
const open = new Set<Socket>();
after(() => {
  for (const socket of open) socket.destroy();
});

interface FakeConn {
  socket: Socket;
  first: Record<string, unknown>;
  frames: Frame[];
  onFrame(listener: (frame: Frame) => void): void;
  closed: Promise<void>;
  send(kind: (typeof FRAME)[keyof typeof FRAME], body?: Buffer | string): void;
  json(kind: (typeof FRAME)[keyof typeof FRAME], value: unknown): void;
  answer(result: unknown): void;
  line(value: unknown): void;
}

/** A daemon that hands each connection's first line, then its frames, to `onConnection` */
async function fakeDaemon(onConnection: (conn: FakeConn) => void): Promise<{ path: string; server: Server }> {
  const path = join(scratch, `s${n++}`);
  const server = createServer((socket) => {
    open.add(socket);
    let buffered = Buffer.alloc(0);
    let conn: FakeConn | null = null;
    const decoder = new FrameDecoder();
    const listeners: Array<(frame: Frame) => void> = [];
    let closedResolve: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => (closedResolve = resolve));
    socket.on('close', () => closedResolve());
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      if (conn) {
        for (const frame of decoder.push(chunk)) {
          conn.frames.push(frame);
          for (const listener of listeners) listener(frame);
        }
        return;
      }
      buffered = Buffer.concat([buffered, chunk]);
      const newline = buffered.indexOf(0x0a);
      if (newline < 0) return;
      const first = JSON.parse(buffered.subarray(0, newline).toString('utf8')) as Record<string, unknown>;
      const rest = buffered.subarray(newline + 1);
      conn = {
        socket,
        first,
        frames: [],
        onFrame: (listener) => listeners.push(listener),
        closed,
        send: (kind, body) => socket.write(encodeFrame(kind, body)),
        json: (kind, value) => socket.write(encodeJsonFrame(kind, value)),
        answer: (result) => socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: first.id, result })}\n`),
        line: (value) => socket.write(`${JSON.stringify(value)}\n`),
      };
      onConnection(conn);
      if (rest.length) socket.emit('data', rest);
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  after(() => server.close());
  return { path, server };
}

async function until<T>(what: string, probe: () => T | null | undefined | false, ms = 5_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const reasonOf = (reason: string) => (error: unknown) => error instanceof MeshError && error.reason === reason;

test('frames round-trip whole or split anywhere, and an unknown kind or an oversized frame is refused', () => {
  const frames = [encodeJsonFrame(FRAME.HEAD, { status: 200, headers: {} }), encodeFrame(FRAME.DATA, Buffer.alloc(70_000, 7)), encodeFrame(FRAME.END)];
  const all = Buffer.concat(frames);
  for (const step of [1, 3, 4096, all.length]) {
    const decoder = new FrameDecoder();
    const out: Frame[] = [];
    for (let at = 0; at < all.length; at += step) out.push(...decoder.push(all.subarray(at, at + step)));
    assert.deepEqual(
      out.map((f) => [f.kind, f.body.length]),
      [
        [FRAME.HEAD, Buffer.byteLength(JSON.stringify({ status: 200, headers: {} }))],
        [FRAME.DATA, 70_000],
        [FRAME.END, 0],
      ],
    );
  }
  assert.throws(() => new FrameDecoder().push(Buffer.from([42, 0, 0, 0, 0])), /unknown kind/);
  const oversized = Buffer.alloc(5);
  oversized.writeUInt8(FRAME.DATA, 0);
  oversized.writeUInt32BE(MAX_DATA + 1, 1);
  assert.throws(() => new FrameDecoder().push(oversized), /bytes/);
  const longEnd = Buffer.from([FRAME.END, 0, 0, 0, 1, 0]);
  assert.throws(() => new FrameDecoder().push(longEnd), /bytes/);
});

test('the version range names the side to update, and a forwarded request acts as device:<id>', () => {
  assert.equal(apiFit({ current: API_VERSION, min: API_VERSION }), 'ok');
  assert.equal(apiFit({ current: 3, min: 2 }, 4), 'device-too-old');
  assert.equal(apiFit({ current: 3, min: 2 }, 1), 'this-too-old');
  assert.equal(apiFit(null), 'unknown');
  assert.equal(deviceActor('ab12'), 'device:ab12');
  assert.equal(isDeviceActor('device:ab12'), true);
  assert.equal(isDeviceActor('device:'), false);
  assert.equal(isDeviceActor('server:1'), false);
  assert.equal(isDeviceActor(null), false);
});

test('a capacity reading is the machine as Node sees it, and a reporter says a failure once', async () => {
  const reading = readCapacity({ slots: 4, active: 9 });
  assert.ok(reading.cpus >= 1 && reading.memTotalBytes > 0 && reading.memAvailableBytes <= reading.memTotalBytes);
  assert.equal(reading.runSlots, 4);
  assert.equal(reading.runsActive, 9);
  const sent: MeshCapacityReading[] = [];
  const logs: string[] = [];
  let fail = true;
  const reporter = new CapacityReporter({
    report: async (r) => {
      if (fail) throw new MeshError('unavailable', 'the mesh is not running');
      sent.push(r);
    },
    runs: () => ({ slots: 2, active: 1 }),
    log: (m) => logs.push(m),
  });
  await reporter.reportNow();
  await reporter.reportNow();
  assert.equal(logs.length, 1, 'a failure is said once');
  fail = false;
  await reporter.reportNow();
  assert.equal(sent[0]?.runSlots, 2);
});

test('a request: refused before the device, answered with a body both ways, broken off by an error frame', async () => {
  const opened: Record<string, unknown>[] = [];
  const { path } = await fakeDaemon((conn) => {
    const params = conn.first.params as Record<string, unknown>;
    opened.push(params);
    if (conn.first.method !== 'forward.open') return conn.socket.destroy();
    if (params.path === '/api/off') {
      conn.line({ jsonrpc: '2.0', id: conn.first.id, error: { code: -32000, message: 'the device is not connected', data: { reason: 'device-offline' } } });
      return void conn.socket.end();
    }
    // Through a relay the daemon says so: the request is slow, and worth telling the person
    conn.answer(params.path === '/api/relayed' ? { device: params.device, name: 'B', via: 'relay', slow: true } : { device: params.device, name: 'B' });
    if (params.path === '/api/relayed') {
      conn.json(FRAME.HEAD, { status: 200, headers: {} });
      conn.send(FRAME.END);
      return void conn.socket.end();
    }
    if (params.path === '/api/not-serving') {
      conn.json(FRAME.ERROR, { reason: 'not-serving', message: 'no core' });
      return void conn.socket.end();
    }
    if (params.path === '/api/broken') {
      conn.json(FRAME.HEAD, { status: 200, headers: { 'content-type': 'text/plain' } });
      conn.send(FRAME.DATA, 'half');
      conn.json(FRAME.ERROR, { reason: 'forward-failed', message: 'the device went away' });
      return void conn.socket.end();
    }
    // Echo: the body back once it ended, in pieces
    conn.onFrame((frame) => {
      if (frame.kind !== FRAME.END) return;
      const body = Buffer.concat(conn.frames.filter((f) => f.kind === FRAME.DATA).map((f) => f.body));
      conn.json(FRAME.HEAD, { status: 201, headers: { 'content-type': 'application/octet-stream' } });
      for (let at = 0; at < body.length; at += 300_000) conn.send(FRAME.DATA, body.subarray(at, at + 300_000));
      conn.send(FRAME.END);
      conn.socket.end();
    });
  });
  const client = new ForwardClient({ socketPath: path });

  await assert.rejects(client.request('b'.repeat(64), { path: '/api/off' }), reasonOf('device-offline'));
  await assert.rejects(client.request('b'.repeat(64), { path: '/api/not-serving' }), reasonOf('not-serving'));

  const big = Buffer.alloc(3 * MAX_DATA + 17, 5);
  const res = await client.request('b'.repeat(64), { method: 'POST', path: '/api/echo', headers: { 'content-type': 'application/octet-stream' }, body: big });
  assert.equal(res.status, 201);
  assert.equal(res.deviceName, 'B');
  assert.deepEqual([res.via, res.slow], [null, false], 'a daemon that does not say');
  const relayed = await client.request('b'.repeat(64), { path: '/api/relayed' });
  assert.deepEqual([relayed.via, relayed.slow], ['relay', true]);
  await relayed.body.toArray();
  assert.equal(res.headers['content-type'], 'application/octet-stream');
  const back = Buffer.concat(await res.body.toArray());
  assert.ok(back.equals(big), 'the body came back whole');
  const last = opened.at(-1);
  assert.equal(last?.apiVersion, API_VERSION);
  assert.equal(last?.kind, 'http');

  // A stream body is sent as it comes
  async function* pieces(): AsyncGenerator<string> {
    yield 'one,';
    yield 'two';
  }
  const streamed = await client.request('b'.repeat(64), { method: 'PUT', path: '/api/echo', body: pieces() });
  assert.equal(Buffer.concat(await streamed.body.toArray()).toString(), 'one,two');

  const broken = await client.request('b'.repeat(64), { path: '/api/broken' });
  assert.equal(broken.status, 200);
  await assert.rejects(broken.body.toArray(), reasonOf('forward-failed'));
});

test('a connection lost under a GET is asked once more; a write, a second loss or an answer inside a body is said as connection-lost', async () => {
  // Each path loses its connection as many times as `losses` says before answering
  const asked = new Map<string, number>();
  const losses: Record<string, number> = { '/api/once': 1, '/api/twice': 2, '/api/write': 1, '/api/page': 1 };
  const { path } = await fakeDaemon((conn) => {
    const params = conn.first.params as Record<string, unknown>;
    const at = String(params.path);
    const n = (asked.get(at) ?? 0) + 1;
    asked.set(at, n);
    conn.answer({ device: params.device, name: 'B' });
    const lose = n <= (losses[at] ?? 0);
    if (lose && at === '/api/page') {
      // The head and half the page came, then the connection to the device went away
      conn.json(FRAME.HEAD, { status: 200, headers: { 'content-type': 'application/json' } });
      conn.send(FRAME.DATA, '{"half":');
    }
    if (lose) {
      conn.json(FRAME.ERROR, { reason: 'connection-lost', message: "the connection to the device was lost before its answer's end" });
      return void conn.socket.end();
    }
    conn.json(FRAME.HEAD, { status: 200, headers: { 'content-type': 'application/json' } });
    conn.send(FRAME.DATA, '{"ok":true}');
    conn.send(FRAME.END);
    conn.socket.end();
  });
  const client = new ForwardClient({ socketPath: path });
  const device = 'b'.repeat(64);

  const once = await client.request(device, { path: '/api/once' });
  assert.equal(Buffer.concat(await once.body.toArray()).toString(), '{"ok":true}');
  assert.equal(asked.get('/api/once'), 2, 'asked once more');

  await assert.rejects(client.request(device, { path: '/api/twice' }), reasonOf('connection-lost'));
  assert.equal(asked.get('/api/twice'), 2, 'only once more');

  await assert.rejects(client.request(device, { method: 'POST', path: '/api/write', body: '{}' }), reasonOf('connection-lost'));
  assert.equal(asked.get('/api/write'), 1, 'a write is never asked twice');

  // Inside a body the asker decides: the whole answer is asked again once, through `retryWhenLost`
  const half = await client.request(device, { path: '/api/page' });
  await assert.rejects(half.body.toArray(), reasonOf('connection-lost'));
  const whole = await retryWhenLost({ method: 'GET' }, async () => {
    const res = await client.request(device, { path: '/api/page', retry: false });
    return Buffer.concat(await res.body.toArray()).toString();
  });
  assert.equal(whole, '{"ok":true}');
  assert.equal(asked.get('/api/page'), 2);
});

test('an asker that stops reading gives the request up, and an aborted request closes its connection', async () => {
  let left = false;
  const { path } = await fakeDaemon((conn) => {
    conn.answer({ device: 'x', name: 'B' });
    conn.json(FRAME.HEAD, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    let i = 0;
    const timer = setInterval(() => conn.send(FRAME.DATA, `data: ${i++}\n\n`), 5);
    void conn.closed.then(() => {
      clearInterval(timer);
      left = true;
    });
  });
  const client = new ForwardClient({ socketPath: path });
  const res = await client.request('x', { path: '/api/events' });
  const first = await new Promise<Buffer>((resolve) => res.body.once('data', resolve));
  assert.match(first.toString(), /^data: 0/);
  res.body.destroy();
  await until('the daemon to see the asker leave', () => left);

  const controller = new AbortController();
  left = false;
  const pending = client.request('x', { path: '/api/events', signal: controller.signal });
  const aborted = await pending;
  controller.abort();
  await assert.rejects(aborted.body.toArray(), reasonOf('aborted'));
  await until('the aborted connection to close', () => left);
});

test('a WebSocket: opened by a 101, messages both ways, closed both ways; anything else is not-upgraded', async () => {
  const { path } = await fakeDaemon((conn) => {
    const params = conn.first.params as Record<string, unknown>;
    conn.answer({ device: 'x', name: 'B' });
    if (params.path !== '/api/terminal') {
      conn.json(FRAME.HEAD, { status: 401, headers: {} });
      conn.send(FRAME.END);
      return void conn.socket.end();
    }
    assert.equal(params.kind, 'ws');
    conn.json(FRAME.HEAD, { status: 101, headers: { 'sec-websocket-protocol': 'claudio' } });
    conn.onFrame((frame) => {
      if (frame.kind === FRAME.WS_CLOSE) {
        conn.send(FRAME.WS_CLOSE, frame.body);
        conn.socket.end();
      } else conn.send(frame.kind, frame.body);
    });
  });
  const client = new ForwardClient({ socketPath: path });
  await assert.rejects(client.socket('x', { path: '/api/other' }), reasonOf('not-upgraded'));
  const ws = await client.socket('x', { path: '/api/terminal' });
  const got: Array<string | Buffer> = [];
  ws.onMessage((data) => got.push(data));
  const closed = new Promise<[number, string]>((resolve) => ws.onClose((code, reason) => resolve([code, reason])));
  ws.send('ls\r');
  ws.send(Buffer.from([1, 2, 3]));
  await until('both echoes', () => got.length === 2);
  assert.equal(got[0], 'ls\r');
  assert.deepEqual(got[1], Buffer.from([1, 2, 3]));
  ws.close(1000, 'bye');
  assert.deepEqual(await closed, [1000, 'bye']);
});

test('serving: the core announces its range, takes each request with its claim and answers it', async () => {
  const replies = new Map<string, Frame[]>();
  let served: Record<string, unknown> | null = null;
  const { path } = await fakeDaemon((conn) => {
    const method = conn.first.method;
    if (method === 'forward.accept') {
      const id = (conn.first.params as { id: string }).id;
      if (id === 'f1') {
        conn.answer({ from: { person: 'p'.repeat(64), device: 'a'.repeat(64), deviceName: 'A' }, kind: 'http', method: 'POST', path: '/api/whoami', headers: { accept: 'application/json' } });
        conn.send(FRAME.DATA, 'hello ');
        conn.send(FRAME.DATA, 'there');
        conn.send(FRAME.END);
      } else {
        conn.answer({ from: { person: 'p'.repeat(64), device: 'a'.repeat(64), deviceName: 'A' }, kind: 'ws', method: 'GET', path: '/api/terminal', headers: {} });
        conn.send(FRAME.WS_TEXT, 'early');
      }
      const frames: Frame[] = [];
      replies.set(id, frames);
      conn.onFrame((frame) => frames.push(frame));
    }
  });
  // The serving connection: events.subscribe, then forward.serve, then notifications
  const daemon = await fakeServeDaemon(path, (params) => (served = params));
  const seen: ForwardInboundRequest[] = [];
  const server = new ForwardServer({
    socketPath: daemon,
    handler: {
      async http(req, reply) {
        seen.push(req);
        const body = Buffer.concat(await req.body.toArray()).toString();
        reply.head(200, { 'content-type': 'application/json' });
        reply.end(JSON.stringify({ actor: req.actor, body }));
      },
      socket(req, upgrade) {
        seen.push(req);
        const ws = upgrade.accept();
        ws.onMessage((data) => ws.send(`echo ${String(data)}`));
      },
    },
  });
  server.start();
  after(() => server.stop());
  await until('forward.serve', () => served);
  assert.deepEqual((served as unknown as { apiVersion: unknown }).apiVersion, { current: API_VERSION, min: API_VERSION_MIN });
  await until('serving', () => server.serving);
  await until('the answer', () => replies.get('f1')?.some((f) => f.kind === FRAME.END));
  const [head, ...rest] = replies.get('f1') ?? [];
  assert.equal(head?.kind, FRAME.HEAD);
  assert.deepEqual(JSON.parse(head?.body.toString() ?? ''), { status: 200, headers: { 'content-type': 'application/json' } });
  const body = Buffer.concat(rest.filter((f) => f.kind === FRAME.DATA).map((f) => f.body)).toString();
  assert.deepEqual(JSON.parse(body), { actor: `device:${'a'.repeat(64)}`, body: 'hello there' });
  assert.equal(seen[0]?.from.deviceName, 'A');
  assert.deepEqual(seen[0]?.headers, { accept: 'application/json' });

  await until('the WebSocket echo', () => replies.get('f2')?.some((f) => f.kind === FRAME.WS_TEXT));
  assert.equal(replies.get('f2')?.[0]?.kind, FRAME.HEAD);
  assert.equal(JSON.parse(replies.get('f2')?.[0]?.body.toString() ?? '').status, 101);
  assert.equal(replies.get('f2')?.find((f) => f.kind === FRAME.WS_TEXT)?.body.toString(), 'echo early', 'a message sent before the accept is not lost');
});

/**
 * A fake daemon socket for `ForwardServer`'s own connection: it answers `events.subscribe` and
 * `forward.serve`, then announces two requests; `forward.accept` connections go to `acceptPath`'s
 * daemon, which is the same socket in the real one, so this one forwards them there.
 */
async function fakeServeDaemon(acceptPath: string, onServe: (params: Record<string, unknown>) => void): Promise<string> {
  const path = join(scratch, `serve${n++}`);
  const server = createServer((socket) => {
    open.add(socket);
    let buffer = '';
    let piped = false;
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      if (piped) return;
      buffer += chunk.toString('utf8');
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const message = JSON.parse(buffer.slice(0, newline)) as { id?: number; method: string; params: Record<string, unknown> };
        buffer = buffer.slice(newline + 1);
        if (message.method === 'forward.accept') {
          // Hand the connection to the accepting daemon, the line included
          piped = true;
          const upstream = createConnectionTo(acceptPath);
          upstream.write(`${JSON.stringify(message)}\n`);
          socket.pipe(upstream).pipe(socket);
          return;
        }
        socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} })}\n`);
        if (message.method === 'forward.serve') {
          onServe(message.params);
          socket.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'forward.incoming', params: { id: 'f1' } })}\n`);
          socket.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'forward.incoming', params: { id: 'f2' } })}\n`);
        }
        newline = buffer.indexOf('\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  after(() => server.close());
  return path;
}

function createConnectionTo(path: string): Socket {
  const socket = connect(path);
  open.add(socket);
  socket.on('error', () => undefined);
  return socket;
}
