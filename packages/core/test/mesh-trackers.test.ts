import assert from 'node:assert/strict';
import test from 'node:test';
import type { IssueRef } from '@claudio/shared';
import type { MeshProjectMember, MeshProjectPost } from '../src/mesh/index.ts';
import {
  ackField,
  externalField,
  externalOf,
  isTrackerSyncPost,
  ownerPost,
  ownerStep,
  parseOwnerPost,
  readAsk,
  readExternals,
  syncOwners,
  trackerOfTag,
  trackerTag,
} from '../src/trackers/mesh-sync.ts';

/*
 * The rules of a tracker synced against a shared project (docs/mesh-trackers.md), as pure functions:
 * who owns the sync from the channel, when a device takes it, renews it or gives it up, and how a
 * linked issue and a member's ask travel as fields of a shared item.
 */

const JOSE = 'a'.repeat(64);
const ANA = 'b'.repeat(64);
const LEA = 'c'.repeat(64);
const JOSE_DESK = '1'.repeat(64);
const JOSE_LAPTOP = '2'.repeat(64);
const ANA_DESK = '3'.repeat(64);
const HOUR = 60 * 60_000;
const NOW = Date.parse('2026-12-18T12:00:00Z');

const member = (person: string, role: MeshProjectMember['role'], ...devices: string[]): MeshProjectMember => ({
  person,
  name: person === JOSE ? 'Jose' : person === ANA ? 'Ana' : 'Lea',
  role,
  addedMs: 1,
  removedMs: role === null ? 2 : null,
  devices: devices.map((device, i) => ({ device, name: `device ${String(i)}`, seq: 1 })),
});

const MEMBERS = [member(JOSE, 'owner', JOSE_DESK, JOSE_LAPTOP), member(ANA, 'member', ANA_DESK), member(LEA, 'viewer')];

let op = 0;
const post = (person: string, device: string, text: string, atMs: number, chat: string | null = null): MeshProjectPost => {
  op += 1;
  return { op: op.toString(16).padStart(64, '0'), by: { person, device, chat }, atMs, text };
};

test('the newest record of a member who writes names the sync owner of each tracker', () => {
  const channel = [
    post(JOSE, JOSE_DESK, ownerPost('youtrack', 'own'), NOW - 3 * HOUR),
    post(ANA, ANA_DESK, 'a plain post about the release', NOW - 2 * HOUR),
    post(ANA, ANA_DESK, ownerPost('youtrack', 'own'), NOW - HOUR),
    post(JOSE, JOSE_LAPTOP, ownerPost('github-issues', 'own'), NOW - HOUR),
  ];
  const owners = syncOwners(channel, MEMBERS, NOW);
  assert.deepEqual(owners.get('youtrack'), { tracker: 'youtrack', device: ANA_DESK, person: ANA, atMs: NOW - HOUR, stale: false });
  assert.equal(owners.get('github-issues')?.device, JOSE_LAPTOP, 'each tracker has its own owner');
  assert.equal(owners.get('gitlab-issues'), undefined);
});

test("an agent's post, a viewer's, a removed member's and a revoked device's record name nobody", () => {
  const base = post(JOSE, JOSE_DESK, ownerPost('youtrack', 'own'), NOW - 3 * HOUR);
  const byAgent = post(ANA, ANA_DESK, ownerPost('youtrack', 'own'), NOW - HOUR, 'chat-1');
  assert.equal(syncOwners([base, byAgent], MEMBERS, NOW).get('youtrack')?.device, JOSE_DESK, "an agent's post never moves the sync");
  const byViewer = post(LEA, 'f'.repeat(64), ownerPost('youtrack', 'own'), NOW - HOUR);
  assert.equal(syncOwners([base, byViewer], MEMBERS, NOW).get('youtrack')?.device, JOSE_DESK, 'a viewer does not sync');
  const anaRemoved = MEMBERS.map((m) => (m.person === ANA ? member(ANA, null, ANA_DESK) : m));
  const byAna = post(ANA, ANA_DESK, ownerPost('youtrack', 'own'), NOW - HOUR);
  assert.equal(syncOwners([byAna], anaRemoved, NOW).get('youtrack'), undefined, 'removing the member hands the sync over at once');
  assert.equal(syncOwners([base], MEMBERS, NOW, { revoked: (d) => d === JOSE_DESK }).get('youtrack'), undefined, 'a revoked device syncs nothing');
});

test('a release leaves the tracker with nobody, and a record past the threshold is stale', () => {
  const owned = post(JOSE, JOSE_DESK, ownerPost('youtrack', 'own'), NOW - 2 * HOUR);
  const released = post(JOSE, JOSE_DESK, ownerPost('youtrack', 'release'), NOW - HOUR);
  assert.equal(syncOwners([owned, released], MEMBERS, NOW).get('youtrack'), undefined);
  const old = post(JOSE, JOSE_DESK, ownerPost('youtrack', 'own'), NOW - 25 * HOUR);
  assert.equal(syncOwners([old], MEMBERS, NOW).get('youtrack')?.stale, true);
  assert.equal(syncOwners([old], MEMBERS, NOW, { staleMs: 48 * HOUR }).get('youtrack')?.stale, false);
});

test('a configured device takes a sync nobody holds or that went stale, renews its own and gives it up when unconfigured', () => {
  const fresh = { tracker: 'youtrack' as const, device: JOSE_DESK, person: JOSE, atMs: NOW - HOUR, stale: false };
  assert.equal(ownerStep(undefined, ANA_DESK, true, NOW), 'take');
  assert.equal(ownerStep({ ...fresh, stale: true }, ANA_DESK, true, NOW), 'take', 'an owner that stayed off past the threshold hands over');
  assert.equal(ownerStep(fresh, ANA_DESK, true, NOW), 'none', 'a held sync is not taken');
  assert.equal(ownerStep(undefined, ANA_DESK, false, NOW), 'none', 'a device without the tracker never takes it');
  assert.equal(ownerStep(fresh, JOSE_DESK, true, NOW), 'none');
  assert.equal(ownerStep({ ...fresh, atMs: NOW - 9 * HOUR }, JOSE_DESK, true, NOW), 'renew');
  assert.equal(ownerStep(fresh, JOSE_DESK, false, NOW), 'release');
});

test('records parse only with the mark and a known tracker', () => {
  assert.deepEqual(parseOwnerPost(ownerPost('gitlab-issues', 'release')), { tracker: 'gitlab-issues', action: 'release' });
  assert.equal(isTrackerSyncPost(ownerPost('youtrack', 'own')), true);
  assert.equal(parseOwnerPost('claudio:tracker-sync/v1\n{"tracker":"jira","action":"own"}'), null);
  assert.equal(parseOwnerPost('claudio:tracker-sync/v1\nnot json'), null);
  assert.equal(parseOwnerPost('{"tracker":"youtrack","action":"own"}'), null);
});

test('ops from the tracker are tagged with it, and only a known tracker reads back from a tag', () => {
  assert.equal(trackerTag('youtrack'), 'tracker:youtrack');
  assert.equal(trackerOfTag('tracker:github-issues'), 'github-issues');
  assert.equal(trackerOfTag('tracker:jira'), null);
  assert.equal(trackerOfTag('chat-1'), null);
  assert.equal(trackerOfTag(null), null);
});

const issue = (over: Partial<IssueRef> = {}): IssueRef => ({
  tracker: 'github-issues',
  key: '12',
  scope: 'acme/app',
  externalId: 'I_kw12',
  title: 'Checkout ignores the coupon',
  state: 'open',
  url: 'https://github.com/acme/app/issues/12',
  importedAt: '2026-12-18T10:00:00Z',
  syncedAt: null,
  syncState: 'none',
  syncReason: null,
  ...over,
});

test('a linked issue travels in a field of its own, named after the issue, with its id, address and sync outcome', () => {
  const shared = externalOf(issue({ syncState: 'failed', syncReason: 'write-unconfirmed' }));
  assert.ok(shared);
  assert.equal(shared.field, externalField('github-issues', 'ACME/App', '12'), 'the repository is compared without case, as GitHub does');
  assert.notEqual(shared.field, externalField('github-issues', 'acme/other', '12'), 'the same number in another repository is another issue');
  assert.deepEqual(shared.value, {
    tracker: 'github-issues',
    scope: 'acme/app',
    key: '12',
    externalId: 'I_kw12',
    url: 'https://github.com/acme/app/issues/12',
    title: 'Checkout ignores the coupon',
    state: 'open',
    syncState: 'failed',
    syncReason: 'write-unconfirmed',
  });
  assert.equal(externalOf(issue({ scope: null })), null, 'a link that never recorded its repository stays on its device');
  const read = readExternals({ title: 'x', [shared.field]: shared.value, [externalField('youtrack', 'PROJ', 'PROJ-1')]: null });
  assert.deepEqual(read.get(shared.field), shared.value);
  assert.equal(read.get(externalField('youtrack', 'PROJ', 'PROJ-1')), null, 'null is an unlinked issue');
  assert.equal(read.size, 2);
});

test("another member's issue field that does not hold together is left out", () => {
  const good = externalOf(issue());
  assert.ok(good);
  const other = externalField('github-issues', 'acme/app', '13');
  const read = readExternals({
    [other]: good.value,
    [externalField('github-issues', 'acme/app', '14')]: { ...good.value, key: '14', url: 'javascript:alert(1)' },
    [externalField('github-issues', 'acme/app', '15')]: { ...good.value, key: '15', syncState: 'failed', syncReason: 'because' },
    [externalField('github-issues', 'acme/app', '16')]: { ...good.value, key: '16', tracker: 'jira' },
    extnothex: good.value,
  });
  assert.equal(read.size, 0, 'a value under another issue\'s name, a script address, an unknown reason or tracker');
});

test('an ask is a merge or one issue, checked, and each tracker answers it in a field of its own', () => {
  const merge = { id: 'ab'.repeat(16), column: 'done', merge: { host: 'github', closed: [{ scope: 'acme/app', key: '12' }] }, issue: null };
  assert.deepEqual(readAsk(merge), merge);
  assert.deepEqual(readAsk({ ...merge, merge: { host: 'github', closed: null } })?.merge, { host: 'github', closed: null });
  const again = { id: 'cd'.repeat(16), column: 'in_review', merge: null, issue: { tracker: 'youtrack', scope: 'PROJ', key: 'PROJ-1' } };
  assert.deepEqual(readAsk(again), again);
  assert.equal(readAsk({ ...again, merge: merge.merge }), null, 'a merge and an issue at once');
  assert.equal(readAsk({ ...merge, column: 'in_progress' }), null, 'a merge is Done');
  assert.equal(readAsk({ ...again, id: 'x' }), null);
  assert.equal(readAsk({ ...again, issue: { tracker: 'youtrack', scope: 'PROJ', key: '--help' } }), null, 'a key that could read as a flag');
  assert.equal(readAsk(null), null);
  assert.equal(ackField('github-issues'), 'trackerackgithubissues');
  assert.notEqual(ackField('github-issues'), ackField('gitlab-issues'));
});
