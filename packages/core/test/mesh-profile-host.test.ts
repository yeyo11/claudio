import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test, { after } from 'node:test';
import type { CliCanary, MeshProfileEvent } from '@claudio/shared';
import type { ClaudioEventInput } from '../src/events.ts';
import { MeshRequestError, parseProfileSwitches } from '../src/mesh-host.ts';
import { MeshError, ProfileHost, type ClaudioDocuments, type MeshDeviceList, type MeshProfileSwitches, type MeshProfileSwitchesPatch, type ProfileSecrets } from '../src/mesh/index.ts';
import { account, canary, FakeMesh, shared, SWITCHES, type Account } from './mesh-profile-harness.ts';

/*
 * The profile wired into the core (docs/mesh-profile.md, "Wiring"): `ProfileHost` over a daemon kept
 * in memory and a fake `claude`. It applies the profile when it starts and when another device's
 * operations arrive, says both on the stream as `mesh.profile`, stops a kind of write the canary
 * stops and reports why, and serves a view of the profile that never carries a value.
 */

const made: Account[] = [];
const hosts: ProfileHost[] = [];
after(async () => {
  await Promise.all(hosts.map((h) => h.detach()));
  for (const a of made) rmSync(a.root, { recursive: true, force: true });
});

/** The daemon of the harness, with the switches, confirmations and device list the host also asks for */
class HostMesh extends FakeMesh {
  confirmations: [string, string | null][] = [];

  async setProfileSwitches(patch: MeshProfileSwitchesPatch): Promise<MeshProfileSwitches> {
    const s = this.current.switches;
    this.current.switches = { ...s, ...patch, secrets: { ...s.secrets, ...(patch.secrets ?? {}) }, confirmed: s.confirmed };
    // The daemon's projection marks each item with this device's switch
    for (const item of this.current.items) {
      const kind = item.kind === 'signin' || item.kind === 'secret' ? null : item.kind;
      item.on = kind === null ? this.current.switches.secrets[item.item] === true : item.on;
    }
    return structuredClone(this.current.switches);
  }

  async confirmProfile(item: string, op: string | null): Promise<MeshProfileSwitches> {
    this.confirmations.push([item, op]);
    if (op === null) delete this.current.switches.confirmed[item];
    else this.current.switches.confirmed[item] = op;
    return structuredClone(this.current.switches);
  }

  async devices(): Promise<MeshDeviceList> {
    return { person: 'p', personName: 'Jose', devices: [{ device: 'dev-a', name: 'Desk A', enrolledMs: 1, holdsPersonKey: true, revoked: null, self: false, online: true }] };
  }
}

/** A store kept in memory, standing in for Claudio's documents or the vault */
function memoryStore(initial: Record<string, unknown> = {}): ClaudioDocuments & ProfileSecrets & { docs: Record<string, unknown> } {
  const docs: Record<string, unknown> = { ...initial };
  return {
    docs,
    list: () => ({ ...docs }),
    async write(name, value) {
      if (value === null) delete docs[name];
      else docs[name] = value;
    },
  };
}

function setup(tag: string, items: ReturnType<typeof shared>[], opts: { canary?: CliCanary | null; secrets?: Record<string, unknown> } = {}) {
  const a = account(tag);
  made.push(a);
  const mesh = new HostMesh({ items, switches: structuredClone(SWITCHES) });
  const events: ClaudioEventInput[] = [];
  const logs: string[] = [];
  const claudio = memoryStore();
  const secrets = memoryStore(opts.secrets);
  const host = new ProfileHost({
    wiring: { configDir: a.configDir, stateFile: a.stateFile, exec: a.exec, canary: () => (opts.canary === undefined ? canary() : opts.canary), home: a.home, path: a.bin, claudio, secrets },
    ledgerFile: join(a.root, 'ledger.json'),
    emit: (event) => events.push(event),
    // The watcher's own passes are tested elsewhere; here every pass is one the test asks for
    debounceMs: 60_000,
    log: (line) => logs.push(line),
  });
  hosts.push(host);
  return { a, mesh, host, events, logs, claudio, secrets };
}

const profileEvents = (events: ClaudioEventInput[]): Omit<MeshProfileEvent, 'id' | 'at'>[] => events.filter((e): e is Omit<MeshProfileEvent, 'id' | 'at'> => e.type === 'mesh.profile');

async function until<T>(what: string, probe: () => T | null | undefined | false, ms = 5_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('attaching applies the profile at once, says so on the stream, and the view names devices and outcomes but never a value', async () => {
  const { a, mesh, host, events, claudio } = setup('attach', [
    shared('file:CLAUDE.md', { text: 'from Desk A\n' }, { device: 'dev-a' }),
    shared('claudio:tool-presets', { defaultPresetId: null, presets: [{ id: 'read-only', name: 'Read only', allowedTools: ['Read'] }] }, { device: 'dev-a' }),
    shared('secret:youtrack', { YOUTRACK_TOKEN: 'perm-secret-token' }, { device: 'dev-a', on: false }),
  ]);
  host.attach(mesh, 'dev-me');
  assert.equal(host.running, true);
  const applied = await until('the first application', () => profileEvents(events).find((e) => e.change === 'applied'));
  assert.deepEqual([...applied.items].sort(), ['claudio:tool-presets', 'file:CLAUDE.md']);
  assert.equal(applied.notApplied, 0);
  assert.equal(readFileSync(join(a.configDir, 'CLAUDE.md'), 'utf8'), 'from Desk A\n');
  assert.ok(claudio.docs['tool-presets'], "Claudio's document went through its store");

  const view = await host.view();
  const text = JSON.stringify(view);
  for (const value of ['perm-secret-token', 'from Desk A', 'Read only']) assert.equal(text.includes(value), false, `the view carries no value (${value})`);
  const file = view.items.find((i) => i.item === 'file:CLAUDE.md');
  assert.equal(file?.from?.device, 'dev-a');
  assert.equal(file?.from?.deviceName, 'Desk A');
  assert.deepEqual(file?.result, { item: 'file:CLAUDE.md', outcome: 'applied', detail: null });
  assert.equal(view.items.find((i) => i.item === 'secret:youtrack')?.result?.outcome, 'switched-off', 'a secret stays off until switched on here');
  assert.deepEqual(view.lastApply?.notApplied, [], 'switched-off is the person’s choice, not something left undone');
  assert.deepEqual(view.blocked, []);

  // Attaching again for the same daemon and device neither restarts nor applies again
  host.attach(mesh, 'dev-me');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(profileEvents(events).filter((e) => e.change === 'applied').length, 1);
});

test('a failing CLI canary stops that kind of write, and the view, the stream and the log say why', async () => {
  const { a, mesh, host, events, logs, claudio } = setup(
    'canary',
    [shared('file:CLAUDE.md', { text: 'never written\n' }), shared('settings:model', 'opus'), shared('claudio:guards', { mode: 'observe' })],
    { canary: canary({ s2: 'fail' }) },
  );
  host.attach(mesh, 'dev-me');
  const applied = await until('the application', () => profileEvents(events).find((e) => e.change === 'applied'));
  assert.equal(applied.notApplied, 2);
  assert.deepEqual(applied.items, ['claudio:guards'], "Claudio's own documents need no canary");
  assert.equal(existsSync(join(a.configDir, 'CLAUDE.md')), false);
  assert.deepEqual(claudio.docs.guards, { mode: 'observe' });

  const view = await host.view();
  assert.deepEqual(
    view.lastApply?.notApplied.map((r) => [r.item, r.outcome]),
    [
      ['file:CLAUDE.md', 'canary-failed'],
      ['settings:model', 'canary-failed'],
    ],
  );
  assert.match(view.lastApply?.notApplied[0]?.detail ?? '', /s2 failed/);
  assert.ok(view.blocked.some((b) => b.kind === 'file' && b.outcome === 'canary-failed'));
  assert.ok(view.blocked.some((b) => b.kind === 'plugin' && b.outcome === 'canary-failed'), 'every kind that stands on s2');
  assert.equal(view.blocked.some((b) => b.kind === 'mcp'), false, 'MCP servers stand on s1 and s3c, which passed');
  assert.equal(view.blocked.some((b) => b.kind === 'claudio' || b.kind === 'secret'), false);
  assert.equal(logs.filter((l) => l.includes('s2 failed')).length, 2, 'once per kind, not once per item');
});

test("another device's operations are said as changed, then applied here", async () => {
  const { a, mesh, host, events } = setup('received', [shared('file:CLAUDE.md', { text: 'one\n' }, { device: 'dev-a' })]);
  host.attach(mesh, 'dev-me');
  await until('the first application', () => profileEvents(events).some((e) => e.change === 'applied'));
  mesh.current.items = [shared('file:CLAUDE.md', { text: 'two\n' }, { device: 'dev-a' })];
  host.received(['file:CLAUDE.md'], 'dev-a');
  await until('the second application', () => profileEvents(events).filter((e) => e.change === 'applied').length === 2);
  const changed = profileEvents(events).find((e) => e.change === 'changed');
  assert.deepEqual(changed && { items: changed.items, from: changed.from }, { items: ['file:CLAUDE.md'], from: 'dev-a' });
  assert.equal(readFileSync(join(a.configDir, 'CLAUDE.md'), 'utf8'), 'two\n');
});

test('switching a secret on applies the one received and sends the one held here; a guard applies once its version is confirmed', async () => {
  const { a, mesh, host, events, secrets } = setup(
    'switches',
    [shared('secret:youtrack', { YOUTRACK_HOST: 'https://yt.example', YOUTRACK_TOKEN: 't-from-a' }, { device: 'dev-a', on: false }), shared('settings:permissions', { allow: ['Bash(ls)'] }, { op: 'f'.repeat(64) })],
    { secrets: { 'claude-code': { ANTHROPIC_API_KEY: 'sk-held-here' } } },
  );
  host.attach(mesh, 'dev-me');
  await until('the first application', () => profileEvents(events).some((e) => e.change === 'applied'));
  assert.equal((await host.view()).items.find((i) => i.item === 'settings:permissions')?.result?.outcome, 'needs-confirmation');
  assert.equal(secrets.docs.youtrack, undefined);
  assert.equal(mesh.writes.length, 0, 'nothing of a secret leaves while it is off');

  await host.setSwitches({ secrets: { 'secret:youtrack': true, 'secret:claude-code': true } }, { 'settings:permissions': 'f'.repeat(64) });
  assert.deepEqual(secrets.docs.youtrack, { YOUTRACK_HOST: 'https://yt.example', YOUTRACK_TOKEN: 't-from-a' });
  assert.deepEqual(mesh.confirmations, [['settings:permissions', 'f'.repeat(64)]]);
  const settings = JSON.parse(readFileSync(join(a.configDir, 'settings.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(settings.permissions, { allow: ['Bash(ls)'] });
  assert.deepEqual(
    mesh.writes.flat().map((w) => w.item),
    ['secret:claude-code'],
    "this device's own secret is sent once switched on, the received one is not sent back",
  );
  const view = await host.view();
  assert.equal(view.items.find((i) => i.item === 'settings:permissions')?.confirmed, true);
  assert.deepEqual(view.secrets, ['secret:claude-code', 'secret:youtrack']);
  assert.equal(JSON.stringify(view).includes('sk-held-here'), false);
  const sent = profileEvents(events).find((e) => e.change === 'changed');
  assert.deepEqual(sent && { items: sent.items, from: sent.from }, { items: ['secret:claude-code'], from: 'dev-me' });
});

test('a detached host does nothing with what arrives, and its view is refused', async () => {
  const { mesh, host, events } = setup('detached', [shared('file:CLAUDE.md', { text: 'x' })]);
  host.attach(mesh, 'dev-me');
  await until('the first application', () => profileEvents(events).some((e) => e.change === 'applied'));
  await host.detach();
  assert.equal(host.running, false);
  const before = events.length;
  host.received(['file:CLAUDE.md'], 'dev-a');
  assert.equal(events.length, before);
  await assert.rejects(host.view(), (error: unknown) => error instanceof MeshError && error.reason === 'not-enrolled');
});

test('the switches a route takes: kinds as booleans, secrets one by one, guards confirmed by op, anything else refused with 400', () => {
  const op = 'A'.repeat(64);
  assert.deepEqual(parseProfileSwitches({ plugins: false, secrets: { 'signin:docs|ab': true, 'secret:youtrack': false }, confirmed: { 'settings:hooks': op, 'settings:permissions': null } }), {
    patch: { plugins: false, secrets: { 'signin:docs|ab': true, 'secret:youtrack': false } },
    confirmed: { 'settings:hooks': op.toLowerCase(), 'settings:permissions': null },
  });
  for (const body of [
    'text',
    { plugins: 'yes' },
    { colour: true },
    { secrets: { 'file:CLAUDE.md': true } },
    { secrets: { 'secret:youtrack': 'on' } },
    { confirmed: { 'settings:model': op } },
    { confirmed: { 'settings:hooks': 'abc' } },
    { secrets: Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`secret:s${i}`, true])) },
  ]) {
    assert.throws(() => parseProfileSwitches(body), (error: unknown) => error instanceof MeshRequestError && error.statusCode === 400, JSON.stringify(body).slice(0, 80));
  }
});
