import assert from 'node:assert/strict';
import test from 'node:test';
import type { IssueRef, TrackerId } from '@claudio/shared';
import type { MeshProjectMember, MeshProjectPost } from '../src/mesh/index.ts';
import { pullRequestBody, pullRequestTitle } from '../src/pull-requests.ts';
import { linkedIssueLines, neutralizeMentions } from '../src/trackers/links.ts';
import {
  ackField,
  ASK_FIELD,
  ASK_TIMEOUT_MS,
  externalField,
  externalOf,
  isTrackerSyncPost,
  issueUrl,
  keyInScope,
  leftUnanswered,
  MAX_ISSUES_PER_ITEM,
  ownerPost,
  ownerStep,
  parseOwnerPost,
  RateBudget,
  readAsk,
  readExternals,
  syncOwners,
  trackerOfTag,
  trackerTag,
  validScope,
  type OwnerAction,
  type SyncOwner,
} from '../src/trackers/mesh-sync.ts';

/*
 * The rules of a tracker synced against a shared project (docs/mesh-trackers.md), as pure functions:
 * who owns the sync from the channel, when a device takes it, renews it or gives it up, how a linked
 * issue and a member's ask travel as fields of a shared item, what each is checked against, and the
 * budgets on the owner.
 */

const JOSE = 'a'.repeat(64);
const ANA = 'b'.repeat(64);
const LEA = 'c'.repeat(64);
const BEA = 'e'.repeat(64);
const JOSE_DESK = '1'.repeat(64);
const JOSE_LAPTOP = '2'.repeat(64);
const ANA_DESK = '3'.repeat(64);
const BEA_DESK = '4'.repeat(64);
const HOUR = 60 * 60_000;
const NOW = Date.parse('2026-12-18T12:00:00Z');
const YT = 'https://yt.example';

const member = (person: string, role: MeshProjectMember['role'], ...devices: string[]): MeshProjectMember => ({
  person,
  name: person === JOSE ? 'Jose' : person === ANA ? 'Ana' : person === BEA ? 'Bea' : 'Lea',
  role,
  addedMs: 1,
  removedMs: role === null ? 2 : null,
  devices: devices.map((device, i) => ({ device, name: `device ${String(i)}`, seq: 1 })),
});

const MEMBERS = [member(JOSE, 'owner', JOSE_DESK, JOSE_LAPTOP), member(ANA, 'member', ANA_DESK), member(LEA, 'viewer'), member(BEA, 'member', BEA_DESK)];

let op = 0;
const post = (person: string, device: string, text: string, atMs: number, chat: string | null = null): MeshProjectPost => {
  op += 1;
  return { op: op.toString(16).padStart(64, '0'), by: { person, device, chat }, atMs, text };
};

const record = (action: OwnerAction, scope = 'PROJ', tracker: TrackerId = 'youtrack', host: string | null = YT): string => ownerPost({ tracker, action, scope, host, manual: false });

test('the newest record of a member who writes names the sync owner of each tracker, with its scope and instance', () => {
  const channel = [
    post(JOSE, JOSE_DESK, record('own'), NOW - 3 * HOUR),
    post(ANA, ANA_DESK, 'a plain post about the release', NOW - 2 * HOUR),
    post(ANA, ANA_DESK, record('own'), NOW - HOUR),
    post(JOSE, JOSE_LAPTOP, record('own', 'acme/app', 'github-issues', 'https://github.com'), NOW - HOUR),
  ];
  const owners = syncOwners(channel, MEMBERS, NOW, { projectOwner: JOSE });
  assert.deepEqual(owners.get('youtrack'), { tracker: 'youtrack', device: ANA_DESK, person: ANA, scope: 'PROJ', host: YT, atMs: NOW - HOUR, stale: false, manual: false }, 'a handover between devices that sync the same scope');
  assert.equal(owners.get('github-issues')?.device, JOSE_LAPTOP, 'each tracker has its own owner');
  assert.deepEqual([...(owners.everOwned.get('youtrack') ?? [])].sort(), [JOSE_DESK, ANA_DESK].sort());
});

test("an agent's post, a viewer's, a removed member's and a revoked device's record name nobody", () => {
  const base = post(JOSE, JOSE_DESK, record('own'), NOW - 3 * HOUR);
  const byAgent = post(ANA, ANA_DESK, record('own'), NOW - HOUR, 'chat-1');
  assert.equal(syncOwners([base, byAgent], MEMBERS, NOW).get('youtrack')?.device, JOSE_DESK, "an agent's post never moves the sync");
  const byViewer = post(LEA, 'f'.repeat(64), record('own'), NOW - HOUR);
  assert.equal(syncOwners([base, byViewer], MEMBERS, NOW).get('youtrack')?.device, JOSE_DESK, 'a viewer does not sync');
  const anaRemoved = MEMBERS.map((m) => (m.person === ANA ? member(ANA, null, ANA_DESK) : m));
  const byAna = post(ANA, ANA_DESK, record('own'), NOW - HOUR);
  assert.equal(syncOwners([byAna], anaRemoved, NOW).get('youtrack'), undefined, 'removing the member hands the sync over at once');
  assert.equal(syncOwners([base], MEMBERS, NOW, { revoked: (d) => d === JOSE_DESK }).get('youtrack'), undefined, 'a revoked device syncs nothing');
});

test('M1: a member cannot release, nor point at another scope, a sync another device holds; the shared project owner can', () => {
  const held = post(ANA, ANA_DESK, record('own'), NOW - 2 * HOUR);
  const wipe = post(BEA, BEA_DESK, record('release'), NOW - HOUR);
  assert.equal(syncOwners([held, wipe], MEMBERS, NOW, { projectOwner: JOSE }).get('youtrack')?.device, ANA_DESK, "another member's release is ignored");
  const hijack = post(BEA, BEA_DESK, record('own', 'SECRET'), NOW - HOUR);
  assert.equal(syncOwners([held, hijack], MEMBERS, NOW, { projectOwner: JOSE }).get('youtrack')?.scope, 'PROJ', "another member's own for another scope is ignored");
  const otherInstance = post(BEA, BEA_DESK, record('own', 'PROJ', 'youtrack', 'https://evil.example'), NOW - HOUR);
  assert.equal(syncOwners([held, otherInstance], MEMBERS, NOW, { projectOwner: JOSE }).get('youtrack')?.host, YT, 'nor for another instance');
  const byOwner = post(JOSE, JOSE_DESK, record('own', 'NEW'), NOW - HOUR);
  assert.deepEqual(
    [syncOwners([held, byOwner], MEMBERS, NOW, { projectOwner: JOSE }).get('youtrack')?.device, syncOwners([held, byOwner], MEMBERS, NOW, { projectOwner: JOSE }).get('youtrack')?.scope],
    [JOSE_DESK, 'NEW'],
    'the shared project owner moves it anywhere',
  );
  const ownersRelease = post(JOSE, JOSE_DESK, record('release'), NOW - HOUR);
  assert.equal(syncOwners([held, ownersRelease], MEMBERS, NOW, { projectOwner: JOSE }).get('youtrack'), undefined, 'and may release it');
  const holderRelease = post(ANA, ANA_DESK, record('release'), NOW - HOUR);
  assert.equal(syncOwners([held, holderRelease], MEMBERS, NOW, { projectOwner: JOSE }).get('youtrack'), undefined, 'the holder releases its own');
});

test('M1: a forged owner that answers no ask loses the sync to a device of the same scope', () => {
  const forged = post(BEA, BEA_DESK, record('own'), NOW - 2 * HOUR);
  const ask = { id: 'ab'.repeat(16), column: 'in_review', merge: null, issue: { tracker: 'youtrack', scope: 'PROJ', key: 'PROJ-1' }, atMs: NOW - HOUR };
  const items = [{ fields: { [ASK_FIELD]: ask } }];
  const owner = syncOwners([forged], MEMBERS, NOW, { projectOwner: JOSE, unanswered: (o) => leftUnanswered(items, o, NOW) }).get('youtrack');
  assert.equal(owner?.stale, true, `an ask left past ${String(ASK_TIMEOUT_MS / 60_000)} minutes`);
  assert.equal(ownerStep(owner, ANA_DESK, true, NOW), 'take');
  const taken = post(ANA, ANA_DESK, record('own'), NOW);
  assert.equal(syncOwners([forged, taken], MEMBERS, NOW, { projectOwner: JOSE }).get('youtrack')?.device, ANA_DESK);
  const answered = [{ fields: { [ASK_FIELD]: ask, [ackField('youtrack')]: ask.id } }];
  assert.equal(leftUnanswered(answered, owner as SyncOwner, NOW), false);
  assert.equal(leftUnanswered([{ fields: { [ASK_FIELD]: { ...ask, atMs: NOW - 60_000 } } }], owner as SyncOwner, NOW), false, 'a fresh ask is still being worked on');
});

test('a release leaves the tracker with nobody, and a record past the threshold is stale and can be taken by anyone', () => {
  const owned = post(JOSE, JOSE_DESK, record('own'), NOW - 2 * HOUR);
  const released = post(JOSE, JOSE_DESK, record('release'), NOW - HOUR);
  assert.equal(syncOwners([owned, released], MEMBERS, NOW).get('youtrack'), undefined);
  const old = post(JOSE, JOSE_DESK, record('own'), NOW - 25 * HOUR);
  assert.equal(syncOwners([old], MEMBERS, NOW).get('youtrack')?.stale, true);
  assert.equal(syncOwners([old], MEMBERS, NOW, { staleMs: 48 * HOUR }).get('youtrack')?.stale, false);
  const elsewhere = post(BEA, BEA_DESK, record('own', 'OTHER'), NOW);
  assert.equal(syncOwners([old, elsewhere], MEMBERS, NOW).get('youtrack')?.device, BEA_DESK, 'a stale sync goes to whoever takes it');
});

test('a configured device takes a sync nobody holds or that went stale, renews its own and gives it up when unconfigured', () => {
  const fresh: SyncOwner = { tracker: 'youtrack', device: JOSE_DESK, person: JOSE, scope: 'PROJ', host: YT, atMs: NOW - HOUR, stale: false, manual: false };
  assert.equal(ownerStep(undefined, ANA_DESK, true, NOW), 'take');
  assert.equal(ownerStep({ ...fresh, stale: true }, ANA_DESK, true, NOW), 'take', 'an owner that stayed off past the threshold hands over');
  assert.equal(ownerStep(fresh, ANA_DESK, true, NOW), 'none', 'a held sync is not taken');
  assert.equal(ownerStep(undefined, ANA_DESK, false, NOW), 'none', 'a device without the tracker never takes it');
  assert.equal(ownerStep(fresh, JOSE_DESK, true, NOW), 'none');
  assert.equal(ownerStep({ ...fresh, atMs: NOW - 9 * HOUR }, JOSE_DESK, true, NOW), 'renew');
  assert.equal(ownerStep(fresh, JOSE_DESK, false, NOW), 'release');
});

test('records parse only with the mark, a known tracker, a scope it could have and a clean address', () => {
  assert.deepEqual(parseOwnerPost(ownerPost({ tracker: 'gitlab-issues', action: 'release', scope: 'group/sub/app', host: 'https://gitlab.example/', manual: true })), {
    tracker: 'gitlab-issues',
    action: 'release',
    scope: 'group/sub/app',
    host: 'https://gitlab.example',
    manual: true,
  });
  assert.equal(isTrackerSyncPost(record('own')), true);
  assert.equal(parseOwnerPost('claudio:tracker-sync/v1\n{"tracker":"jira","action":"own","scope":"X"}'), null);
  assert.equal(parseOwnerPost('claudio:tracker-sync/v1\nnot json'), null);
  assert.equal(parseOwnerPost(record('own', 'not a short name')), null);
  assert.equal(parseOwnerPost(record('own', 'PROJ', 'youtrack', 'javascript:alert(1)')), null);
  assert.equal(parseOwnerPost(record('own', 'PROJ', 'youtrack', 'https://user:pw@yt.example')), null);
});

test('ops from the tracker are tagged with it, and only a known tracker reads back from a tag', () => {
  assert.equal(trackerTag('youtrack'), 'tracker:youtrack');
  assert.equal(trackerOfTag('tracker:github-issues'), 'github-issues');
  assert.equal(trackerOfTag('tracker:jira'), null);
  assert.equal(trackerOfTag('chat-1'), null);
  assert.equal(trackerOfTag(null), null);
});

test("H1: a YouTrack key of another project is outside the scope, and a field or an ask naming one is not read", () => {
  assert.equal(keyInScope('youtrack', 'PRJ', 'PRJ-5'), true);
  assert.equal(keyInScope('youtrack', 'prj', 'PRJ-5'), true);
  assert.equal(keyInScope('youtrack', 'PRJ', 'SECRET-5'), false);
  assert.equal(keyInScope('github-issues', 'acme/app', '12'), true);
  assert.equal(keyInScope('github-issues', 'acme/app', 'PRJ-1'), false);
  const smuggled = { tracker: 'youtrack', scope: 'PRJ', key: 'SECRET-5', externalId: null, url: null, title: 'x', state: 'Open', syncState: 'none', syncReason: null };
  assert.equal(readExternals({ [externalField('youtrack', 'PRJ', 'SECRET-5')]: smuggled }).size, 0);
  assert.equal(readAsk({ id: 'ab'.repeat(16), column: 'in_review', merge: null, issue: { tracker: 'youtrack', scope: 'PRJ', key: 'SECRET-5' }, atMs: NOW }), null);
  assert.equal(externalOf(issue({ tracker: 'youtrack', scope: 'PRJ', key: 'SECRET-5' })), null, 'nor is one sent');
});

test("M3: a scope must be one the tracker could have", () => {
  assert.equal(validScope('github-issues', 'acme/app'), true);
  assert.equal(validScope('github-issues', 'acme/sub/app'), false);
  assert.equal(validScope('github-issues', 'acme/app Closes #1'), false);
  assert.equal(validScope('gitlab-issues', 'group/sub/app'), true);
  assert.equal(validScope('gitlab-issues', 'group/../app'), false);
  assert.equal(validScope('gitlab-issues', 'app'), false);
  assert.equal(validScope('youtrack', 'PROJ'), true);
  assert.equal(validScope('youtrack', 'acme/app'), false);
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
  assert.equal(shared.value.externalId, 'I_kw12');
  assert.equal(shared.value.syncReason, 'write-unconfirmed');
  assert.equal(externalOf(issue({ scope: null })), null, 'a link that never recorded its repository stays on its device');
  const read = readExternals({ title: 'x', [shared.field]: shared.value, [externalField('youtrack', 'PROJ', 'PROJ-1')]: null });
  assert.deepEqual(read.get(shared.field), shared.value);
  assert.equal(read.get(externalField('youtrack', 'PROJ', 'PROJ-1')), null, 'null is an unlinked issue');
});

test("L4: a link's address is built from its tracker, scope and key on the owner's instance, never taken from the member", () => {
  const value = { ...(externalOf(issue())?.value ?? {}), url: 'https://evil.example/phish' };
  const field = externalField('github-issues', 'acme/app', '12');
  assert.equal(readExternals({ [field]: value }).get(field)?.url, 'https://github.com/acme/app/issues/12');
  const yt = { ...value, tracker: 'youtrack', scope: 'PROJ', key: 'PROJ-3' };
  const ytField = externalField('youtrack', 'PROJ', 'PROJ-3');
  assert.equal(readExternals({ [ytField]: yt }, () => YT).get(ytField)?.url, `${YT}/issue/PROJ-3`);
  assert.equal(readExternals({ [ytField]: yt }).get(ytField)?.url, null, 'with no instance in force there is no address');
  assert.equal(issueUrl('gitlab-issues', 'g/app', '4', 'https://gitlab.example'), 'https://gitlab.example/g/app/-/issues/4');
});

test("another member's issue field that does not hold together is left out", () => {
  const good = externalOf(issue());
  assert.ok(good);
  const read = readExternals({
    [externalField('github-issues', 'acme/app', '13')]: good.value,
    [externalField('github-issues', 'acme/app', '15')]: { ...good.value, key: '15', syncState: 'failed', syncReason: 'because' },
    [externalField('github-issues', 'acme/app', '16')]: { ...good.value, key: '16', tracker: 'jira' },
    extnothex: good.value,
  });
  assert.equal(read.size, 0, "a value under another issue's name, an unknown reason or tracker");
});

test('M5: an item carries at most twenty issues, whatever a member shares', () => {
  const fields: Record<string, unknown> = {};
  for (let n = 1; n <= 30; n += 1) {
    const value = externalOf(issue({ key: String(n) }))?.value;
    fields[externalField('github-issues', 'acme/app', String(n))] = value;
  }
  assert.equal([...readExternals(fields).values()].filter((v) => v !== null).length, MAX_ISSUES_PER_ITEM);
});

test('an ask is a merge or one issue, checked, and each tracker answers it in a field of its own', () => {
  const merge = { id: 'ab'.repeat(16), column: 'done', merge: { host: 'github', number: 7 }, issue: null, atMs: NOW };
  assert.deepEqual(readAsk(merge), merge);
  const again = { id: 'cd'.repeat(16), column: 'in_review', merge: null, issue: { tracker: 'youtrack', scope: 'PROJ', key: 'PROJ-1' }, atMs: NOW };
  assert.deepEqual(readAsk(again), again);
  assert.equal(readAsk({ ...again, merge: merge.merge }), null, 'a merge and an issue at once');
  assert.equal(readAsk({ ...merge, column: 'in_progress' }), null, 'a merge is Done');
  assert.equal(readAsk({ ...merge, merge: { host: 'evil', number: 7 } }), null);
  assert.equal(readAsk({ ...again, id: 'x' }), null);
  assert.equal(readAsk({ ...again, issue: { tracker: 'youtrack', scope: 'PROJ', key: '--help' } }), null, 'a key that could read as a flag');
  assert.equal(readAsk(null), null);
  assert.equal(ackField('github-issues'), 'trackerackgithubissues');
  assert.notEqual(ackField('github-issues'), ackField('gitlab-issues'));
});

test('M4: a budget takes so many per key in its window, then refuses until the window moves on', () => {
  const budget = new RateBudget(3, HOUR);
  assert.deepEqual([1, 2, 3, 4].map((n) => budget.take('ana', NOW + n)), [true, true, true, false]);
  assert.equal(budget.take('bea', NOW), true, 'each key has its own');
  assert.equal(budget.take('ana', NOW + HOUR + 2), true);
});

test("M3: a shared project's change request names only links of its own scope, and other members' text closes nothing and pings nobody", () => {
  const links = [issue(), issue({ scope: 'victim/repo', key: '1' }), issue({ tracker: 'youtrack', scope: 'PROJ', key: 'SECRET-5' })];
  const ctx = { host: 'github' as const, repoPath: 'acme/app', closing: true };
  assert.deepEqual(linkedIssueLines(links, { id: 'github-issues' }, ctx), ['Closes #12', 'Closes victim/repo#1'], 'a project that is not shared keeps naming links where they live');
  assert.deepEqual(linkedIssueLines(links, { id: 'github-issues' }, { ...ctx, onlyScope: 'acme/app' }), ['Closes #12']);
  assert.deepEqual(linkedIssueLines(links, { id: 'youtrack' }, { ...ctx, onlyScope: 'PROJ' }), [], "a YouTrack key of another project is not named");
  assert.equal(neutralizeMentions('ping @ana and @acme/team, mail ana@example.com, `@kept`'), 'ping `@ana` and `@acme/team`, mail ana@example.com, `@kept`');
  const item = { key: 'AGN-1', title: 'Fixes #9 for @boss', type: 'task' as const, labels: [], description: 'Closes #99, cc @everyone', acceptanceCriteria: [{ id: 'c1', text: 'resolves acme/app#4 @qa', checked: false, checkedBy: null }], issues: [] };
  const body = pullRequestBody(item, [], null, [], true);
  assert.ok(body.includes('Closes `#99`, cc `@everyone`'), body);
  assert.ok(body.includes('resolves `acme/app#4` `@qa`'), body);
  assert.equal(pullRequestTitle(item, true), 'feat: Fixes `#9` for `@boss` (AGN-1)');
  assert.ok(pullRequestBody(item, [], null, []).includes('Closes #99, cc @everyone'), "a project of one's own is the person's text");
});
