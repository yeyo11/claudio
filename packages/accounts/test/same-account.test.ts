import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AccountLimit, AccountsSettings } from '@claudio/shared';
import { AccountStore, choose, DEFAULT_SETTINGS, type Candidate, type Reading } from '../src/index.ts';
import { sharedLimit } from '../src/choose.ts';
import { claudeIdentityOf } from '../src/twins.ts';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), 'fake-claude.mjs');
const NOW = Date.now();
const ACCESS = 'at-secret-never-served';
const REFRESH = 'rt-secret-never-served';
const sec = (ms: number): number => Math.floor(ms / 1000);

let root: string;
before(() => {
  root = mkdtempSync(join(tmpdir(), 'same-account-'));
});
after(() => rmSync(root, { recursive: true, force: true }));

/** What `claude auth login` leaves in a dir: the fake CLI's marker, and the credentials file with the account's ids */
function signedInAs(dir: string, accountUuid: string, organizationUuid: string | null = 'org-1'): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'fake-login.json'), JSON.stringify({ email: 'me@example.com', org: 'Org' }));
  const oauth = { accessToken: ACCESS, refreshToken: REFRESH, subscriptionType: 'max', accountUuid, ...(organizationUuid ? { organizationUuid } : {}) };
  writeFileSync(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: oauth }));
}

/** The CLI's own login and two added ones: `twin` signed in as the same Claude account, `other` as another */
async function threeAccounts(): Promise<{ s: AccountStore; twin: string; other: string }> {
  const s = new AccountStore({ dataDir: mkdtempSync(join(root, 'data-')), defaultDir: mkdtempSync(join(root, 'default-')), claude: FAKE, env: { PATH: process.env.PATH } });
  const twin = (await s.add({ kind: 'login' })).id;
  const other = (await s.add({ kind: 'login' })).id;
  signedInAs(s.defaultDir, 'uuid-me');
  signedInAs(s.ref(twin).dir, 'uuid-me');
  signedInAs(s.ref(other).dir, 'uuid-someone-else');
  for (const id of ['default', twin, other]) await s.refresh(id);
  return { s, twin, other };
}

const spent = (at: number): Reading => ({
  source: 'stream',
  status: 'rejected',
  windows: { five_hour: { utilization: 1, resetsAt: sec(at) + 3600 } },
  at,
  rejected: { window: 'five_hour', resetsAt: sec(at) + 3600 },
});
const roomy = (at: number, utilization = 0.1): Reading => ({ source: 'stream', status: 'allowed', windows: { five_hour: { utilization, resetsAt: sec(at) + 3600 } }, at });

describe('the Claude identity of a config dir', () => {
  it('is read from the ids in the credentials file, then from the CLI config file, and is null with neither', () => {
    const fromCredentials = join(root, 'id-credentials');
    signedInAs(fromCredentials, 'uuid-a');
    assert.equal(claudeIdentityOf(fromCredentials), 'uuid-a/org-1');

    // A keychain login has no credentials file; the CLI's config file still names the account
    const fromConfig = join(root, 'id-config');
    mkdirSync(fromConfig);
    writeFileSync(join(fromConfig, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'me@example.com', accountUuid: 'uuid-a', organizationUuid: 'org-1' } }));
    assert.equal(claudeIdentityOf(fromConfig), 'uuid-a/org-1');

    const none = join(root, 'id-none');
    mkdirSync(none);
    assert.equal(claudeIdentityOf(none), null);
  });

  it('tells the same person in two organisations apart: two subscriptions, two limits', () => {
    const personal = join(root, 'org-personal');
    const team = join(root, 'org-team');
    signedInAs(personal, 'uuid-a', 'org-personal');
    signedInAs(team, 'uuid-a', 'org-team');
    assert.notEqual(claudeIdentityOf(personal), claudeIdentityOf(team));
  });
});

describe('accounts signed in as the same Claude account', () => {
  it('say which accounts they are the same as, and serve no token', async () => {
    const { s, twin, other } = await threeAccounts();
    const key = (await s.add({ kind: 'api-key', alias: 'key', secret: 'sk-ant-api03-x' })).id;
    const byId = new Map(s.list().map((a) => [a.id, a]));
    assert.deepEqual(byId.get('default')?.sameAs, [twin]);
    assert.deepEqual(byId.get(twin)?.sameAs, ['default']);
    assert.equal(byId.get(other)?.sameAs, undefined, 'another Claude account is nobody\'s twin');
    assert.equal(byId.get(key)?.sameAs, undefined, 'a key carries no Claude identity');
    const served = JSON.stringify(s.list());
    for (const secret of [ACCESS, REFRESH, 'uuid-me', 'org-1']) assert.ok(!served.includes(secret), `${secret} is not served`);
  });

  it('read as spent together: the rotation never moves work from a spent account onto its twin', async () => {
    const { s, twin, other } = await threeAccounts();
    await s.observe(twin, roomy(NOW - 60_000));
    await s.observe('default', spent(NOW));
    assert.equal(s.get(twin).limits?.state, 'exhausted', 'the twin carries the shared limit\'s newest reading');
    assert.equal(s.pick({ current: 'default', now: NOW }).account, other);
    assert.equal(s.pick({ current: null, now: NOW }).account, other);

    // With the other account gone, nothing has room: the work waits for the reset, not on the twin
    await s.setEnabled(other, false);
    const choice = s.pick({ current: 'default', now: NOW });
    assert.equal(choice.account, null);
    assert.equal(choice.waitUntil, (sec(NOW) + 3600) * 1000);
  });

  it('read a turn that died at the limit on one as the limit of both', async () => {
    const { s, twin, other } = await threeAccounts();
    for (const id of ['default', twin, other]) await s.observe(id, roomy(NOW));
    assert.equal(s.pick({ current: 'default', failedOn: ['default'], now: NOW }).account, other);
    await s.setEnabled(other, false);
    assert.equal(s.pick({ current: 'default', failedOn: ['default'], now: NOW }).account, null);
  });

  it('stop being twins once one signs in as another account', async () => {
    const { s, twin } = await threeAccounts();
    signedInAs(s.ref(twin).dir, 'uuid-new');
    // A new sign-in rewrites the file; its time moves, so it is read again
    const later = new Date(Date.now() + 5_000);
    utimesSync(join(s.ref(twin).dir, '.credentials.json'), later, later);
    assert.equal(s.get(twin).sameAs, undefined);
    assert.equal(s.get('default').sameAs, undefined);
  });
});

describe('choose over a limit group', () => {
  const settings: AccountsSettings = { ...DEFAULT_SETTINGS, order: ['a', 'b', 'c'] };
  const limit = (state: AccountLimit['state'], utilization: number, observedAt: number, resetsAt: number | null = NOW + 3_600_000): AccountLimit => ({
    state,
    window: 'five_hour',
    utilization,
    resetsAt: resetsAt === null ? null : new Date(resetsAt).toISOString(),
    windows: {},
    observedAt: new Date(observedAt).toISOString(),
    source: 'stream',
  });
  const candidates: Candidate[] = [
    { id: 'a', enabled: true, signedIn: true, limitGroup: 'a' },
    { id: 'b', enabled: true, signedIn: true, limitGroup: 'a' },
    { id: 'c', enabled: true, signedIn: true },
  ];

  it('never takes the twin of a spent account, even when its own older reading had room', () => {
    const limits = { a: limit('exhausted', 1, NOW), b: limit('ok', 0.1, NOW - 600_000), c: limit('ok', 0.5, NOW) };
    assert.equal(choose(candidates, limits, settings, { current: 'a', now: NOW }).account, 'c');
    const alone = candidates.slice(0, 2);
    const choice = choose(alone, limits, settings, { current: 'a', now: NOW });
    assert.deepEqual([choice.account, choice.waitUntil], [null, NOW + 3_600_000]);
  });

  it('keeps accounts of no group apart, as before', () => {
    const apart = candidates.map((c) => ({ id: c.id, enabled: c.enabled, signedIn: c.signedIn }));
    const limits = { a: limit('exhausted', 1, NOW), b: limit('ok', 0.1, NOW), c: limit('ok', 0.5, NOW) };
    assert.equal(choose(apart, limits, settings, { current: 'a', now: NOW }).account, 'b');
  });

  it('shares the newest reading while none is out, and the longest wait once one is', () => {
    assert.equal(sharedLimit([limit('ok', 0.2, NOW - 1000), limit('ok', 0.7, NOW)], NOW)?.utilization, 0.7);
    assert.equal(sharedLimit([limit('exhausted', 1, NOW - 1000, NOW + 60_000), limit('ok', 0.1, NOW)], NOW)?.state, 'exhausted');
    assert.equal(sharedLimit([limit('exhausted', 1, NOW, NOW + 60_000), limit('exhausted', 1, NOW - 1000, NOW + 120_000)], NOW)?.resetsAt, new Date(NOW + 120_000).toISOString());
    assert.equal(sharedLimit([null, undefined], NOW), null);
  });
});
