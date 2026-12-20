import assert from 'node:assert/strict';
import test from 'node:test';
import { DaemonTransport, MAX_PEER_TTL_MS, messageIdOf, parseSignal, type DaemonTransportDeps } from '../src/coordination/daemon-transport.ts';
import { COORDINATION_VERSION, type ClaimMessage, type ClaimRefusedMessage, type ReceivedMessage, type WakeMessage } from '../src/coordination/transport.ts';
import { ClaimKeeper } from '../src/coordination/claim-keeper.ts';
import { HybridClock } from '../src/coordination/hlc.ts';
import type { MeshProjectMembers, MeshProjectMessage, MeshServiceEvent } from '../src/mesh/index.ts';

// `MeshTransport` over the daemon (docs/mesh-coordination.md): claims as signals, live, and an item's
// claim and release also as ops of the log; messages between agents as `message` ops, taken from the
// projection into the handlers once, with the signer the daemon established.

const PROJECT = 'a'.repeat(64);
const JOSE = { person: 'p-jose', personName: 'Jose', device: 'd-jose', deviceName: 'PC-Jose' };
const ANA = { person: 'p-ana', personName: 'Ana', device: 'd-ana', deviceName: 'PC-Ana' };
const T0 = Date.parse('2026-12-18T10:00:00Z');

function rig(opts: { chats?: string[]; elsewhere?: string[]; viewers?: string[]; fail?: boolean } = {}) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const listeners = new Set<(event: MeshServiceEvent) => void>();
  let op = 0;
  const deps: DaemonTransportDeps = {
    self: JOSE,
    call: (async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      if (opts.fail) throw new Error('daemon down');
      if (method === 'project.signal') return { devices: [ANA.device] };
      op += 1;
      return { ops: [{ type: 'message', op: op.toString(16).padStart(64, '0') }], hash: 'h' };
    }) as DaemonTransportDeps['call'],
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ownsChat: (chatId) => (opts.chats ?? ['c-jose']).includes(chatId),
    // Chats of this device that work in another local project than the shared one is mapped onto
    chatInProject: (chatId) => !(opts.elsewhere ?? []).includes(chatId),
    writes: (_project, person) => !(opts.viewers ?? []).includes(person),
  };
  const transport = new DaemonTransport(deps);
  const received: ReceivedMessage[] = [];
  transport.onMessage((r) => received.push(r));
  const emit = (event: MeshServiceEvent) => {
    for (const listener of listeners) listener(event);
  };
  return { transport, calls, received, emit };
}

const hlc = (wall: number, node: string) => ({ wall, counter: 0, node });

function claim(op: ClaimMessage['op'], target: ClaimMessage['target'] = { project: PROJECT, kind: 'item', id: 'item-1' }, holder = { person: ANA.person, device: ANA.device, chat: 'c-ana' }): ClaimMessage {
  return { v: COORDINATION_VERSION, type: 'claim', op, target, holder, ttlMs: 180_000, since: hlc(T0, holder.device), hlc: hlc(T0 + 1, holder.device) };
}

function signal(payload: unknown, from = ANA, project = PROJECT): MeshServiceEvent {
  return { event: 'project.signal', params: { project, person: from.person, personName: from.personName, device: from.device, deviceName: from.deviceName, payload: JSON.stringify(payload) } };
}

test('a claim goes out as a signal, and taking or releasing an item is also an op of the log; a renewal is not', async () => {
  const { transport, calls } = rig();
  const holder = { person: JOSE.person, device: JOSE.device, chat: 'c-jose' };
  transport.publish(PROJECT, { ...claim('claim'), holder });
  transport.publish(PROJECT, { ...claim('renew'), holder });
  transport.publish(PROJECT, { ...claim('release'), holder });
  transport.publish(PROJECT, { ...claim('claim', { project: PROJECT, kind: 'branch', name: 'task/x' }), holder });
  await transport.drain();
  assert.deepEqual(
    calls.map((c) => c.method),
    ['project.signal', 'project.append', 'project.signal', 'project.signal', 'project.append', 'project.signal'],
  );
  assert.deepEqual(calls[1]?.params, { project: PROJECT, ops: [{ type: 'claim', item: 'item-1', ttlMs: 180_000 }], chat: 'c-jose' });
  assert.deepEqual(calls[4]?.params, { project: PROJECT, ops: [{ type: 'release', item: 'item-1' }], chat: 'c-jose' });
  assert.equal(JSON.parse(String(calls[0]?.params.payload)).op, 'claim');
});

test('a daemon that is down loses a claim signal quietly: the TTL is for that', async () => {
  const { transport } = rig({ fail: true });
  transport.publish(PROJECT, claim('renew'));
  await transport.drain();
});

test("a signal is taken with the daemon's signer, for its own project only, and a refusal only from the winning holder's device", () => {
  const { received, emit } = rig();
  emit(signal(claim('claim')));
  assert.equal(received.length, 1);
  assert.deepEqual(received[0]?.signer, ANA);
  // Another project's claim through this one's session
  emit(signal(claim('claim', { project: 'b'.repeat(64), kind: 'item', id: 'x' })));
  // Not JSON, another version, a wake (which never travels as a signal), a TTL past the bound
  emit({ event: 'project.signal', params: { project: PROJECT, person: ANA.person, personName: 'Ana', device: ANA.device, deviceName: 'PC-Ana', payload: '{nope' } });
  emit(signal({ ...claim('claim'), v: 2 }));
  emit(signal({ v: 1, type: 'wake', id: 'm', project: PROJECT, to: { person: JOSE.person, chat: 'c-jose' }, from: { chat: 'c', agent: null }, text: 'x', hlc: hlc(T0, ANA.device), target: { project: PROJECT, kind: 'item', id: 'x' } }));
  emit(signal({ ...claim('claim'), ttlMs: MAX_PEER_TTL_MS + 1 }));
  assert.equal(received.length, 1);
  const refused: ClaimRefusedMessage = {
    v: COORDINATION_VERSION,
    type: 'claim-refused',
    target: { project: PROJECT, kind: 'branch', name: 'main' },
    to: { person: JOSE.person, device: JOSE.device, chat: 'c-jose' },
    holder: { person: ANA.person, device: ANA.device, chat: 'c-ana' },
    since: hlc(T0, ANA.device),
    expiresInMs: 1000,
    lapsed: false,
    hlc: hlc(T0 + 2, ANA.device),
  };
  // A third member naming Ana as the holder cannot make Jose's chat give its claim up
  emit(signal(refused, { person: 'p-bea', personName: 'Bea', device: 'd-bea', deviceName: 'PC-Bea' }));
  assert.equal(received.length, 1);
  emit(signal(refused));
  assert.equal(received.length, 2);
  assert.equal(parseSignal('[]'), null);
});

test("a viewer's signal is not heard", () => {
  const { received, emit } = rig({ viewers: [ANA.person] });
  emit(signal(claim('claim')));
  assert.equal(received.length, 0);
});

test('a session that opens is a session to the handlers; one that closes is nothing', () => {
  const { transport, emit } = rig();
  const peers: Array<{ person: string; device: string }> = [];
  transport.onSession((p) => peers.push(p));
  emit({ event: 'project.peer', params: { device: ANA.device, person: ANA.person, name: 'PC-Ana', up: true } });
  emit({ event: 'project.peer', params: { device: ANA.device, person: ANA.person, name: 'PC-Ana', up: false } });
  assert.deepEqual(peers, [{ person: ANA.person, device: ANA.device }]);
});

test('a message is a message op tagged with the chat, and its id end to end is a UUID of the op', async () => {
  const { transport, calls } = rig();
  const message: WakeMessage = { v: COORDINATION_VERSION, type: 'wake', id: 'local-id', project: PROJECT, to: { person: ANA.person, chat: 'c-ana' }, from: { chat: 'c-jose', agent: null }, text: 'hello', hlc: hlc(T0, JOSE.device) };
  const id = await transport.send({ person: ANA.person }, message);
  assert.deepEqual(calls[0], { method: 'project.append', params: { project: PROJECT, ops: [{ type: 'message', to: ANA.person, toChat: 'c-ana', text: 'hello' }], chat: 'c-jose' } });
  assert.equal(id, messageIdOf('1'.padStart(64, '0')));
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  await assert.rejects(rig({ fail: true }).transport.send({ person: ANA.person }, message), /daemon down/);
});

test("the projection's messages to this person's chats here, in the shared project, reach the handlers once, signed by the op's device", () => {
  const { transport, received } = rig({ chats: ['c-jose', 'c-other'], elsewhere: ['c-other'] });
  const members: MeshProjectMembers = {
    project: PROJECT,
    owner: JOSE.person,
    head: 'h',
    members: [
      { person: ANA.person, name: 'Ana', role: 'member', addedMs: T0, removedMs: null, devices: [{ device: ANA.device, name: 'PC-Ana', seq: 3 }] },
      { person: JOSE.person, name: 'Jose', role: 'owner', addedMs: T0, removedMs: null, devices: [{ device: JOSE.device, name: 'PC-Jose', seq: 9 }] },
    ],
    entries: [],
    offChain: 0,
  };
  const op = 'f'.repeat(64);
  const messages: MeshProjectMessage[] = [
    { op, by: { person: ANA.person, device: ANA.device, chat: 'c-ana' }, atMs: T0, text: 'can you review?', to: JOSE.person, toChat: 'c-jose' },
    // To another person, to the person only, to a chat of another of Jose's devices
    { op: 'e'.repeat(64), by: { person: ANA.person, device: ANA.device, chat: 'c-ana' }, atMs: T0, text: 'x', to: 'p-bea', toChat: 'c-bea' },
    { op: 'd'.repeat(64), by: { person: ANA.person, device: ANA.device, chat: null }, atMs: T0, text: 'x', to: JOSE.person, toChat: null },
    { op: 'c'.repeat(64), by: { person: ANA.person, device: ANA.device, chat: 'c-ana' }, atMs: T0, text: 'x', to: JOSE.person, toChat: 'c-laptop' },
    // To a chat here that works in another project, past the wake policy set for that one
    { op: 'b'.repeat(64), by: { person: ANA.person, device: ANA.device, chat: 'c-ana' }, atMs: T0, text: 'x', to: JOSE.person, toChat: 'c-other' },
  ];
  transport.messages(PROJECT, messages, members);
  transport.messages(PROJECT, messages, members);
  assert.equal(received.length, 1);
  const got = received[0];
  assert.deepEqual(got?.signer, ANA);
  assert.equal(got?.message.type, 'wake');
  if (got?.message.type !== 'wake') return;
  assert.equal(got.message.id, messageIdOf(op));
  assert.deepEqual(got.message.to, { person: JOSE.person, chat: 'c-jose' });
  assert.deepEqual(got.message.from, { chat: 'c-ana', agent: null });
  assert.deepEqual(got.message.hlc, { wall: T0, counter: 0, node: ANA.device });
});

test("a message names its sending chat's agent in the op, and a peer's name is taken only within the daemon's bounds", async () => {
  const { transport, calls, received } = rig();
  const message: WakeMessage = { v: COORDINATION_VERSION, type: 'wake', id: 'local-id', project: PROJECT, to: { person: ANA.person, chat: 'c-ana' }, from: { chat: 'c-jose', agent: 'backend' }, text: 'hello', hlc: hlc(T0, JOSE.device) };
  await transport.send({ person: ANA.person }, message);
  assert.deepEqual(calls[0]?.params.ops, [{ type: 'message', to: ANA.person, toChat: 'c-ana', text: 'hello', agent: 'backend' }]);
  const members: MeshProjectMembers = { project: PROJECT, owner: JOSE.person, head: 'h', members: [], entries: [], offChain: 0 };
  const from = { person: ANA.person, device: ANA.device, chat: 'c-ana' };
  transport.messages(
    PROJECT,
    [
      { op: '1'.repeat(64), by: from, atMs: T0, text: 'a', to: JOSE.person, toChat: 'c-jose', agent: 'reviewer' },
      { op: '2'.repeat(64), by: from, atMs: T0, text: 'b', to: JOSE.person, toChat: 'c-jose', agent: 'two\nlines' },
      { op: '3'.repeat(64), by: from, atMs: T0, text: 'c', to: JOSE.person, toChat: 'c-jose', agent: 'x'.repeat(257) },
      // From a daemon older than the field
      { op: '4'.repeat(64), by: from, atMs: T0, text: 'd', to: JOSE.person, toChat: 'c-jose' },
    ],
    members,
  );
  assert.deepEqual(
    received.map((r) => (r.message.type === 'wake' ? r.message.from.agent : 'not a wake')),
    ['reviewer', null, null, null],
  );
});

test('a message a handler failed to take is handed again at the next read', () => {
  const { transport } = rig();
  let fail = true;
  const taken: string[] = [];
  transport.onMessage((r) => {
    if (fail) throw new Error('database busy');
    taken.push(r.message.type);
  });
  const members: MeshProjectMembers = { project: PROJECT, owner: JOSE.person, head: 'h', members: [], entries: [], offChain: 0 };
  const messages: MeshProjectMessage[] = [{ op: 'f'.repeat(64), by: { person: ANA.person, device: ANA.device, chat: 'c-ana' }, atMs: T0, text: 'x', to: JOSE.person, toChat: 'c-jose' }];
  transport.messages(PROJECT, messages, members);
  fail = false;
  transport.messages(PROJECT, messages, members);
  assert.deepEqual(taken, ['wake']);
});

test('two keepers over the daemon transport: the second person is refused the branch the first holds', () => {
  const jose = rig();
  const keeperJose = new ClaimKeeper({ transport: jose.transport, clock: new HybridClock(JOSE.device), notice: () => undefined });
  // Ana's side: its self is Jose's in the rig, so a transport of her own
  const anaListeners = new Set<(event: MeshServiceEvent) => void>();
  const anaTransport = new DaemonTransport({ self: ANA, call: (async () => ({ devices: [] })) as DaemonTransportDeps['call'], onEvent: (l) => (anaListeners.add(l), () => anaListeners.delete(l)), ownsChat: () => true, chatInProject: () => true, writes: () => true });
  const keeperAna = new ClaimKeeper({ transport: anaTransport, clock: new HybridClock(ANA.device), notice: () => undefined });
  try {
    const branch = { project: PROJECT, kind: 'branch' as const, name: 'task/AGN-1' };
    assert.equal(keeperJose.claim('c-jose', [branch]).taken.length, 1);
    // What Jose's daemon sent reaches Ana's as a signal from Jose's device
    const sent = jose.calls.find((c) => c.method === 'project.signal');
    for (const l of anaListeners) l({ event: 'project.signal', params: { project: PROJECT, ...JOSE, payload: String(sent?.params.payload) } });
    const outcome = keeperAna.claim('c-ana', [branch]);
    assert.equal(outcome.taken.length, 0);
    assert.equal(outcome.refused[0]?.refusal.holder.person, JOSE.person);
  } finally {
    keeperJose.close();
    keeperAna.close();
  }
});
