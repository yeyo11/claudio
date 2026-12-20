import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { after } from 'node:test';
import type { ChatSummary, DeviceCopyChat, DeviceCopyManifest, OrchestrationSummary } from '@claudio/shared';
import { migrate } from '../src/db.ts';
import { CopiesError, DEVICE_COPIES_SETTINGS_FILE, DeviceCopiesSettingsStore, DeviceCopyStore, MISSING_CHATS_MAX, MISSING_ORCHESTRATIONS_MAX } from '../src/copies/index.ts';

/*
 * The rows of the copies (docs/plans/chats-across-devices.md, "Database") and the one setting: a
 * manifest replaces a device's rows without losing what its copies reached, what it no longer holds
 * is marked missing rather than deleted, and a device never speaks for another's continuations.
 */

const scratch = mkdtempSync(join(tmpdir(), 'copies-store-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const B = 'b'.repeat(64);
const C = 'c'.repeat(64);

function store(): DeviceCopyStore {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  return new DeviceCopyStore(db);
}

const entry = (id: string, updatedAt: string, offer: DeviceCopyChat['offer'] = 'offered'): DeviceCopyChat => ({
  summary: { id, updatedAt, startedAt: updatedAt } as unknown as ChatSummary,
  reported: null,
  git: null,
  offer,
  files: [],
});
const orchestration = (id: string, createdAt: string): OrchestrationSummary => ({ id, createdAt }) as unknown as OrchestrationSummary;
const manifest = (chats: DeviceCopyChat[], orchestrations: OrchestrationSummary[] = []): DeviceCopyManifest => ({ device: B, chats, orchestrations });

test('a manifest replaces the rows, newest activity first, and keeps what a copy reached while the chat is offered', () => {
  const rows = store();
  const applied = rows.applyManifest(B, manifest([entry('one', '2026-12-20T10:00:00Z'), entry('two', '2026-12-20T11:00:00Z'), entry('helper', '2026-12-20T09:00:00Z', 'excluded')]), '2026-12-20T12:00:00Z');
  assert.deepEqual(applied.changed.sort(), ['helper', 'one', 'two']);
  assert.deepEqual(rows.chats({ device: B }).map((r) => [r.chatId, r.copyState]), [['two', 'none'], ['one', 'none'], ['helper', 'excluded']]);
  rows.setCopy(B, 'one', { state: 'whole', copiedTo: '2026-12-20T12:00:05Z', bytes: 500 });
  const again = rows.applyManifest(B, manifest([entry('one', '2026-12-20T10:00:00Z'), entry('two', '2026-12-20T11:30:00Z'), entry('helper', '2026-12-20T09:00:00Z', 'excluded')]), '2026-12-20T12:00:15Z');
  assert.deepEqual(again.changed, ['two'], 'only what moved is looked at again');
  const one = rows.chat(B, 'one');
  assert.deepEqual([one?.copyState, one?.copiedTo, one?.bytes, one?.seenAt], ['whole', '2026-12-20T12:00:05Z', 500, '2026-12-20T12:00:15Z']);
  rows.applyManifest(B, manifest([entry('one', '2026-12-20T10:00:00Z', 'too-large')]), '2026-12-20T12:00:30Z');
  assert.equal(rows.chat(B, 'one')?.copyState, 'too-large');
  rows.applyManifest(B, manifest([entry('one', '2026-12-20T10:00:00Z')]), '2026-12-20T12:00:45Z');
  assert.equal(rows.chat(B, 'one')?.copyState, 'none', 'offered again after it was not: nothing of it is here');
});

test('a chat the manifest no longer holds is hidden at once, kept a while, and listed again when it comes back', () => {
  const rows = store();
  rows.applyManifest(B, manifest([entry('one', '2026-12-20T10:00:00Z'), entry('two', '2026-12-20T10:00:00Z')], [orchestration('o1', '2026-12-20T09:00:00Z')]), '2026-12-20T12:00:00Z');
  const applied = rows.applyManifest(B, manifest([entry('one', '2026-12-20T10:00:00Z')]), '2026-12-20T12:01:00Z');
  assert.deepEqual(applied.missing, ['two']);
  assert.deepEqual(rows.chats({ device: B }).map((r) => r.chatId), ['one']);
  assert.equal(rows.chat(B, 'two')?.missingAt, '2026-12-20T12:01:00Z');
  assert.deepEqual(rows.orchestrations({ device: B }), []);
  assert.equal(rows.orchestrations({ device: B, missing: true }).length, 1);
  assert.deepEqual(rows.missingBefore('2026-12-21T12:01:01Z'), [{ device: B, chatId: 'two' }]);
  rows.applyManifest(B, manifest([entry('one', '2026-12-20T10:00:00Z'), entry('two', '2026-12-20T10:00:00Z')], [orchestration('o1', '2026-12-20T09:00:00Z')]), '2026-12-20T12:02:00Z');
  assert.equal(rows.chat(B, 'two')?.missingAt, null);
  assert.equal(rows.orchestrations({ device: B }).length, 1);
  rows.applyManifest(B, manifest([]), '2026-12-20T12:03:00Z');
  rows.dropMissing('2026-12-21T12:03:01Z');
  assert.deepEqual(rows.chats({ device: B, missing: true }), []);
  assert.deepEqual(rows.orchestrations({ device: B, missing: true }), []);
});

test("one device's rows are its own: another's manifest leaves them alone, and forgetting a device keeps the continuations", () => {
  const rows = store();
  rows.applyManifest(B, manifest([entry('one', '2026-12-20T10:00:00Z')]));
  rows.applyManifest(C, { device: C, chats: [entry('three', '2026-12-20T10:00:00Z')], orchestrations: [] });
  rows.notePull(B, { name: 'PC-Rati', etag: '"x"', pulledAt: '2026-12-20T12:00:00Z' });
  rows.notePull(B, { name: 'PC-Rati', error: 'forward.timeout' });
  assert.deepEqual(rows.pull(B), { device: B, name: 'PC-Rati', etag: '"x"', pulledAt: '2026-12-20T12:00:00Z', error: 'forward.timeout' });
  rows.putContinuation({ byDevice: C, chatId: 'new', sourceDevice: B, sourceChat: 'one', state: 'started', stagedPath: null, at: '2026-12-20T12:00:00Z' });
  assert.deepEqual(rows.devices(), [B, C]);
  rows.forgetDevice(B);
  assert.deepEqual(rows.chats().map((r) => r.chatId), ['three']);
  assert.equal(rows.pull(B), null);
  assert.equal(rows.continuations({ sourceDevice: B }).length, 1);
});

test("what another device continued replaces what was held of it, and its rows are always that device's", () => {
  const rows = store();
  rows.putContinuation({ byDevice: 'self', chatId: 'mine', sourceDevice: B, sourceChat: 'x', state: 'staging', stagedPath: '/staged', at: '2026-12-20T12:00:00Z' });
  rows.replaceContinuationsBy(C, [{ byDevice: 'forged', chatId: 'n1', sourceDevice: B, sourceChat: 'one', at: '2026-12-20T11:00:00Z' }]);
  rows.replaceContinuationsBy(C, [{ byDevice: C, chatId: 'n2', sourceDevice: B, sourceChat: 'two', at: '2026-12-20T11:30:00Z' }]);
  assert.deepEqual(rows.continuations({ byDevice: C }).map((r) => [r.byDevice, r.chatId, r.state]), [[C, 'n2', 'started']]);
  assert.equal(rows.continuations({ byDevice: 'forged' }).length, 0);
  rows.setContinuation('self', 'mine', 'started', null);
  assert.deepEqual(rows.continuations({ byDevice: 'self', state: 'started' }).map((r) => [r.chatId, r.stagedPath]), [['mine', null]]);
  rows.removeContinuation('self', 'mine');
  assert.deepEqual(rows.continuations({ sourceChat: 'two' }).map((r) => r.chatId), ['n2']);
});

test('keep is on by default on a desktop or a laptop and off on a server, and the person changes it', async () => {
  for (const [kind, keep] of [['desktop', true], ['laptop', true], ['server', false]] as const) {
    const dir = mkdtempSync(join(scratch, `settings-${kind}-`));
    const settings = new DeviceCopiesSettingsStore(dir, () => kind);
    assert.deepEqual(settings.get(), { keep });
    assert.equal(settings.defaultKeep, keep);
  }
  const dir = mkdtempSync(join(scratch, 'settings-'));
  const settings = new DeviceCopiesSettingsStore(dir, () => 'server');
  assert.deepEqual(await settings.update({ keep: true }), { keep: true });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, DEVICE_COPIES_SETTINGS_FILE), 'utf8')), { keep: true });
  assert.deepEqual(new DeviceCopiesSettingsStore(dir, () => 'server').get(), { keep: true }, 'read back after a restart');
  for (const bad of [{ keep: 'yes' }, { other: true }, [], null]) {
    await assert.rejects(settings.update(bad), (error: unknown) => error instanceof CopiesError && error.statusCode === 400 && error.code === 'copies.bad-request');
  }
});

test('a device whose manifest names new chats every round keeps at most a manifest of missing rows, the newest', () => {
  const rows = store();
  const ids = (round: number): string[] => Array.from({ length: MISSING_CHATS_MAX }, (_, n) => `r${String(round)}-${String(n)}`);
  const orchestrations = (round: number): OrchestrationSummary[] => Array.from({ length: MISSING_ORCHESTRATIONS_MAX }, (_, n) => orchestration(`o${String(round)}-${String(n)}`, '2026-12-20T09:00:00Z'));
  for (let round = 0; round < 4; round++) {
    rows.applyManifest(B, manifest(ids(round).map((id) => entry(id, '2026-12-20T10:00:00Z')), orchestrations(round)), `2026-12-20T12:00:0${String(round)}Z`);
  }
  const missing = rows.chats({ device: B, missing: true }).filter((r) => r.missingAt !== null);
  assert.equal(missing.length, MISSING_CHATS_MAX);
  assert.ok(missing.every((r) => r.chatId.startsWith('r2-')), 'the newest missing rows stay');
  assert.equal(rows.chats({ device: B }).length, MISSING_CHATS_MAX, 'the listed ones are all there');
  assert.equal(rows.orchestrations({ device: B, missing: true }).filter((o) => o.missingAt !== null).length, MISSING_ORCHESTRATIONS_MAX);
  // Another device's rows are not its to cut
  rows.applyManifest(C, { device: C, chats: [entry('kept', '2026-12-20T10:00:00Z')], orchestrations: [] }, '2026-12-20T12:00:00Z');
  rows.applyManifest(B, manifest([]), '2026-12-20T12:00:09Z');
  assert.equal(rows.chats({ device: C }).length, 1);
});

test('what a copied file was completed against, and what its rewrite is of, are kept per file and go with their chat', () => {
  const rows = store();
  rows.setFileVersions(B, 'chat-1.jsonl', { done: { size: 10, mtimeMs: 1 } });
  rows.setFileVersions(B, 'chat-1.jsonl', { part: { size: 5, mtimeMs: 2 } });
  rows.setFileVersions(B, 'chat-1/subagents/agent-a.jsonl', { done: { size: 3, mtimeMs: 1 } });
  rows.setFileVersions(B, 'chat-10.jsonl', { done: { size: 3, mtimeMs: 1 } });
  assert.deepEqual(rows.fileVersions(B, 'chat-1.jsonl'), { done: { size: 10, mtimeMs: 1 }, part: { size: 5, mtimeMs: 2 } });
  rows.dropFileVersions(B, 'chat-1');
  assert.deepEqual(rows.fileVersions(B, 'chat-1.jsonl'), { done: null, part: null });
  assert.deepEqual(rows.fileVersions(B, 'chat-1/subagents/agent-a.jsonl'), { done: null, part: null });
  assert.deepEqual(rows.fileVersions(B, 'chat-10.jsonl').done, { size: 3, mtimeMs: 1 }, 'another chat whose id starts the same stays');
  rows.notePull(B, { name: 'B' });
  rows.forgetDevice(B);
  assert.equal(rows.fileVersions(B, 'chat-10.jsonl').done, null);
});
