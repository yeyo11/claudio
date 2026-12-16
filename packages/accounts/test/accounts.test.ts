import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AccountLimit, AccountsSettings } from '@claudio/shared';
import { AccountStore, choose, envFor, fold, identify, login, ModelCache, parseInitialize, readCache, readingFromEvent, Readings } from '../src/index.ts';
import { main } from '../src/commands.ts';
import { bare } from './bare-choice.ts';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), 'fake-claude.mjs');
const NOW = Date.parse('2026-10-15T12:00:00Z');
const sec = (ms: number): number => Math.floor(ms / 1000);

let root: string;
let defaultDir: string;
let dataDir: string;
const env = (): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, CLAUDE_CODE_OAUTH_TOKEN: 'leaked', ANTHROPIC_API_KEY: 'leaked' });

const store = (): AccountStore => new AccountStore({ dataDir, defaultDir, claude: FAKE, env: env() });

before(() => {
  root = mkdtempSync(join(tmpdir(), 'accounts-'));
  defaultDir = join(root, 'default-claude');
  dataDir = join(root, 'data');
  mkdirSync(defaultDir, { recursive: true });
  writeFileSync(join(defaultDir, 'settings.json'), '{}');
});
after(() => rmSync(root, { recursive: true, force: true }));

describe('store, dirs and env', () => {
  it('lists the default account with nothing set up', () => {
    const list = store().list();
    assert.deepEqual(list.map((a) => a.id), ['default']);
    assert.equal(list[0]?.limits, null);
  });

  it('adds a login account with its dir, linking projects/ and shared settings', async () => {
    const s = store();
    const a = await s.add({ kind: 'login' });
    const dir = s.ref(a.id).dir;
    assert.equal(dir, join(dataDir, 'accounts', a.id));
    assert.equal(readlinkSync(join(dir, 'projects')), join(defaultDir, 'projects'));
    assert.equal(readlinkSync(join(dir, 'settings.json')), join(defaultDir, 'settings.json'));
    // Things the default dir does not have are not linked
    assert.throws(() => lstatSync(join(dir, 'CLAUDE.md')));
    assert.equal(statSync(dir).mode & 0o777, 0o700);
  });

  it('keeps a token in a 0600 file inside its dir and never in accounts.json', async () => {
    const s = store();
    await assert.rejects(s.add({ kind: 'token', secret: 'sk-x' }), /alias/);
    const a = await s.add({ kind: 'token', alias: 'ci', secret: 'sk-ant-oat-secret' });
    const file = join(s.ref(a.id).dir, 'secret');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.ok(!readFileSync(join(dataDir, 'accounts.json'), 'utf8').includes('sk-ant-oat-secret'));
    assert.ok(!JSON.stringify(s.list()).includes('sk-ant-oat-secret'));
    await assert.rejects(s.add({ kind: 'api-key', alias: 'ci', secret: 'k' }), /already taken/);
  });

  it('envFor carries exactly one account and strips the others', async () => {
    const s = store();
    const token = s.list().find((a) => a.alias === 'ci');
    assert.ok(token);
    const t = envFor(s.ref(token.id), env());
    assert.equal(t.CLAUDE_CODE_OAUTH_TOKEN, 'sk-ant-oat-secret');
    assert.equal(t.ANTHROPIC_API_KEY, undefined);
    assert.equal(t.CLAUDE_CONFIG_DIR, s.ref(token.id).dir);
    const d = envFor(s.ref('default'), env());
    assert.equal(d.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    assert.equal(d.ANTHROPIC_API_KEY, undefined);
    // A default dir that is not the CLI's own (~/.claude) is passed, as tests and custom setups need
    assert.equal(d.CLAUDE_CONFIG_DIR, defaultDir);
    // The CLI's own dir is left unset, so the CLI reads ~/.claude.json and not ~/.claude/.claude.json
    const home = { ...env(), HOME: root };
    assert.equal(envFor({ id: 'default', kind: 'login', dir: join(root, '.claude') }, home).CLAUDE_CONFIG_DIR, undefined);
    // A CLAUDE_CONFIG_DIR the process already had is kept as it is while it names the default's own dir...
    assert.equal(envFor(s.ref('default'), { ...env(), CLAUDE_CONFIG_DIR: `${defaultDir}/` }).CLAUDE_CONFIG_DIR, `${defaultDir}/`);
    // ...and replaced when it names another one, which a chat on another account exports (B15)
    assert.equal(envFor(s.ref('default'), { ...env(), CLAUDE_CONFIG_DIR: '/elsewhere' }).CLAUDE_CONFIG_DIR, defaultDir);
    const key = await s.add({ kind: 'api-key', alias: 'billing', secret: 'sk-ant-api' });
    const k = envFor(s.ref(key.id), env());
    assert.equal(k.ANTHROPIC_API_KEY, 'sk-ant-api');
    assert.equal(k.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  });

  it('a second store on the same data dir sees the first one\'s accounts', () => {
    assert.ok(store().list().length >= 4);
  });

  it('validates settings and policies, and removing an account takes it out of orders', async () => {
    const s = store();
    await assert.rejects(s.setSettings({ threshold: 10 }), /threshold/);
    assert.equal((await s.setSettings({ threshold: 80 })).threshold, 80);
    const [, first] = s.list();
    assert.ok(first);
    const p = await s.createPolicy({ projects: ['p1'], order: [first.id, 'default'] });
    await assert.rejects(s.createPolicy({ projects: ['p1'] }), /already governed/);
    await assert.rejects(s.createPolicy({ projects: ['p2'], order: ['ghost'] }), /account ids/);
    assert.equal(s.policyFor('p1')?.id, p.id);
    const projects = join(defaultDir, 'projects');
    await s.remove(first.id);
    assert.deepEqual(s.policyFor('p1')?.order, ['default']);
    // Removing an account does not touch the default dir it was linked to
    assert.ok(statSync(projects).isDirectory());
    assert.ok(statSync(join(defaultDir, 'settings.json')).isFile());
    await assert.rejects(s.remove('default'), /cannot be removed/);
  });
});

describe('identify and login against a fake claude', () => {
  it('a signed-out dir reads as signed out; login with a pasted code signs it in', async () => {
    const s = store();
    const a = await s.add({ kind: 'login' });
    const ref = s.ref(a.id);
    assert.equal((await identify(ref, { claude: FAKE, env: env() })).signedIn, false);
    const session = login(ref, { claude: FAKE, env: env() });
    assert.equal(await session.url, 'https://claude.example/authorize?state=x');
    session.submitCode('good-code');
    assert.equal(await session.done, 0);
    const refreshed = await s.refresh(a.id);
    assert.equal(refreshed.signedIn, true);
    assert.equal(refreshed.email, `${a.id}@example.com`);
    assert.equal(refreshed.organization, 'Org');
    assert.equal(refreshed.plan, 'max');
  });

  it('a wrong code fails the login', async () => {
    const s = store();
    const a = await s.add({ kind: 'login' });
    const session = login(s.ref(a.id), { claude: FAKE, env: env() });
    await session.url;
    session.submitCode('nope');
    assert.notEqual(await session.done, 0);
    assert.equal((await s.refresh(a.id)).signedIn, false);
  });

  it('token accounts are signed in with no identity', async () => {
    const s = store();
    const a = s.list().find((x) => x.alias === 'ci');
    assert.ok(a);
    const r = await s.refresh(a.id);
    assert.equal(r.email, null);
    assert.equal(r.signedIn, true);
  });
});

describe('readings', () => {
  const info = (status: string, five: number, seven: number) => ({
    status,
    resetsAt: sec(NOW) + 3600,
    rateLimitType: 'five_hour',
    unifiedWindows: { five_hour: { utilization: five, resetsAt: sec(NOW) + 3600 }, seven_day: { utilization: seven, resetsAt: sec(NOW) + 86400 } },
  });

  it('reads a real-shaped rate_limit_event and binds on the higher window', () => {
    const r = readingFromEvent(info('allowed', 0.68, 0.32), NOW);
    assert.ok(r);
    const l = fold(r, NOW);
    assert.equal(l.window, 'five_hour');
    assert.equal(l.utilization, 0.68);
    assert.equal(l.state, 'near', 'near from 0.6, where the bars turn warn');
    assert.equal(fold(readingFromEvent(info('allowed', 0.59, 0.32), NOW) ?? r, NOW).state, 'ok');
    assert.equal(l.source, 'stream');
    assert.equal(fold(readingFromEvent(info('allowed', 0.2, 0.8), NOW) ?? r, NOW).window, 'seven_day');
    assert.equal(fold(readingFromEvent(info('allowed_warning', 0.2, 0.8), NOW) ?? r, NOW).state, 'near');
  });

  it('a rejected event is exhausted on its window until its reset, then unknown, with no use made up', () => {
    const r = readingFromEvent({ status: 'rejected', resetsAt: sec(NOW) + 600, rateLimitType: 'five_hour' }, NOW);
    assert.ok(r);
    const l = fold(r, NOW);
    assert.deepEqual([l.state, l.window, l.resetsAt], ['exhausted', 'five_hour', new Date((sec(NOW) + 600) * 1000).toISOString()]);
    assert.equal(l.utilization, null, 'the event gave no utilization: no 100 % is drawn');
    assert.deepEqual(l.windows, {}, 'and no window is written for it');
    assert.equal(fold(r, NOW + 601_000).state, 'unknown');
    assert.equal(readingFromEvent({ status: 'allowed' }, NOW), null);
  });

  it('a rejected event keeps the use it reported, and binds on its own window', () => {
    const r = readingFromEvent({ ...info('rejected', 0.2, 0.97), rateLimitType: 'five_hour' }, NOW);
    assert.ok(r);
    const l = fold(r, NOW);
    assert.deepEqual([l.state, l.window, l.utilization], ['exhausted', 'five_hour', 0.2]);
    assert.equal(l.windows.seven_day?.utilization, 0.97);
  });

  it('a rejected event with no reset is no reading without a cooldown; one with a reset but no window is out until it', () => {
    assert.equal(readingFromEvent({ status: 'rejected' }, NOW), null);
    assert.equal(readingFromEvent({ status: 'rejected', rateLimitType: 'five_hour' }, NOW), null);
    const r = readingFromEvent({ status: 'rejected', resetsAt: sec(NOW) + 600 }, NOW);
    assert.ok(r);
    const l = fold(r, NOW);
    assert.deepEqual([l.state, l.window, l.resetsAt], ['exhausted', null, new Date(sec(NOW + 600_000) * 1000).toISOString()]);
  });

  it('reads the CLI cache, stamped, and a window past its reset reads unknown', () => {
    const dir = join(root, 'cache-acct');
    mkdirSync(dir, { recursive: true });
    const cache = {
      cachedUsageUtilization: {
        fetchedAtMs: NOW - 60_000,
        utilization: {
          five_hour: { utilization: 9, resets_at: new Date(NOW + 3600_000).toISOString() },
          seven_day: { utilization: 52, resets_at: new Date(NOW + 86400_000).toISOString() },
          seven_day_opus: null,
        },
      },
    };
    writeFileSync(join(dir, '.claude.json'), JSON.stringify(cache));
    const r = readCache(dir);
    assert.ok(r);
    assert.equal(r.at, NOW - 60_000);
    const l = fold(r, NOW);
    assert.equal(l.source, 'cache');
    assert.equal(l.window, 'seven_day');
    assert.equal(l.utilization, 0.52);
    assert.equal(l.observedAt, new Date(NOW - 60_000).toISOString());
    assert.equal(fold(r, NOW + 2 * 86400_000).state, 'unknown');
    assert.equal(readCache(join(root, 'nothing-here')), null);
    writeFileSync(join(dir, '.claude.json'), '{not json');
    assert.equal(readCache(dir), null);
  });

  it('an older reading never replaces a newer one, and the file survives a restart', async () => {
    const file = join(root, 'limits.json');
    const rs = new Readings(file);
    const fresh = readingFromEvent(info('allowed', 0.5, 0.1), NOW);
    const older = { ...(readingFromEvent(info('allowed', 0.9, 0.1), NOW - 5000) ?? assert.fail()), source: 'cache' as const };
    assert.ok(fresh);
    assert.equal(await rs.observe('a', fresh), true);
    assert.equal(await rs.observe('a', older), false);
    assert.equal(new Readings(file).limit('a', NOW)?.utilization, 0.5);
    assert.equal(new Readings(file).limit('b', NOW), null);
  });

  it('the store keeps a stream reading over an older cache one', async () => {
    const s = store();
    const dir = s.ref('default').dir;
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: Date.now() - 10_000, utilization: { five_hour: { utilization: 95, resets_at: new Date(Date.now() + 3600_000).toISOString() } } } }));
    const stream = readingFromEvent({ status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: sec(Date.now()) + 3600 } } }, Date.now());
    assert.ok(stream);
    await s.observe('default', stream);
    assert.equal(await s.readCachedUsage('default'), false);
    assert.equal(s.get('default').limits?.utilization, 0.1);
  });

  it('tells its listeners when a reading or a stored state changes, and not for a reading it kept out', async () => {
    const s = store();
    let heard = 0;
    const off = s.onChange(() => void heard++);
    const at = Date.now() + 60_000;
    const fresh = readingFromEvent({ status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0, resetsAt: sec(at) + 3600 } } }, at);
    const stale = readingFromEvent({ status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: sec(at) + 3600 } } }, at - 1000);
    assert.ok(fresh && stale);
    assert.equal(await s.observe('default', fresh), true);
    assert.equal(heard, 1, 'a new reading is a change');
    assert.equal(await s.observe('default', stale), false);
    assert.equal(heard, 1, 'an older reading that was not kept is none');
    await s.markAuthFailed('default');
    assert.equal(heard, 2, 'a sign-in marked is a change');
    await s.clearAuthFailed('default');
    assert.equal(heard, 3, 'and so is one cleared: the account can take work again');
    off();
    await s.setEnabled('default', true);
    assert.equal(heard, 3, 'an unsubscribed listener hears nothing');
  });
});

describe('choose', () => {
  const settings: AccountsSettings = { rotateOnLimit: true, threshold: 90, hysteresis: 10, cooldownSeconds: 300, strategy: 'order', preferred: null, order: [], newAccountConfig: 'shared', credits: {} };
  const accts = ['a', 'b', 'c'].map((id) => ({ id, enabled: true, signedIn: true }));
  const lim = (u: number | null, extra: Partial<AccountLimit> = {}): AccountLimit => ({
    state: u === null ? 'unknown' : u >= 1 ? 'exhausted' : u >= 0.75 ? 'near' : 'ok',
    window: 'five_hour',
    utilization: u,
    resetsAt: new Date(NOW + 3600_000).toISOString(),
    windows: {},
    observedAt: new Date(NOW).toISOString(),
    source: 'stream',
    ...extra,
  });

  it('off an account that is out, takes one over the margin rather than wait, and still waits when every one is out', () => {
    const opts = { current: 'a', now: NOW };
    // 83 % and 90 % are over the margin (80 %) and at the threshold: neither was a candidate, and the chat waited
    assert.equal(choose(accts, { a: lim(1), b: lim(0.83), c: lim(0.9) }, settings, opts).account, 'b', 'the emptier of the two with room');
    assert.equal(choose(accts, { a: lim(1), b: lim(0.83), c: lim(0.9) }, settings, opts).reason, 'limit');
    // An account merely near the threshold still keeps its chat: the margin is about flapping, and it holds
    assert.equal(choose(accts, { a: lim(0.92), b: lim(0.85), c: lim(0.9) }, settings, opts).account, 'a', 'no move between accounts that are all near the threshold');
    const allOut = choose(accts, { a: lim(1), b: lim(1), c: lim(1) }, settings, opts);
    assert.equal(allOut.account, null, 'with every account out there is nothing to move to');
  });

  it('skips an account that cannot run the chat\'s model, and waits for one that can', () => {
    const canRun = (id: string): boolean => id === 'c';
    const opts = { current: 'a', now: NOW, model: 'opus', canRun };
    assert.equal(choose(accts, { a: lim(1), b: lim(0), c: lim(0.2) }, settings, opts).account, 'c', 'b is free but has no opus');
    const waits = choose(accts, { a: lim(1), b: lim(1), c: lim(1, { resetsAt: new Date(NOW + 7200_000).toISOString() }) }, settings, opts);
    assert.deepEqual(bare(waits), { account: null, reason: null, waitUntil: NOW + 7200_000 }, 'b is back sooner but cannot run it');
    assert.equal(choose(accts, { a: lim(1), b: lim(0) }, settings, { ...opts, model: 'default' }).account, 'b', 'the default model runs anywhere');
    assert.equal(choose(accts, { a: lim(0), b: lim(0), c: lim(0) }, settings, { ...opts, current: null, pinned: 'b' }).account, 'c', 'a pinned account that cannot run it is not kept');
  });

  it('passes over the accounts the turn already failed on, whatever their readings say, with no reset to wait for', () => {
    const opts = { current: 'a', now: NOW, failedOn: ['a'] };
    assert.deepEqual(bare(choose(accts, { a: lim(0.1), b: lim(0.5) }, settings, opts)), { account: 'b', reason: 'limit', waitUntil: null });
    assert.equal(choose(accts, {}, settings, { ...opts, current: 'b', failedOn: ['a', 'b'] }).account, 'c', 'no reading at all');
    assert.deepEqual(bare(choose(accts, {}, settings, { ...opts, failedOn: ['a', 'b', 'c'] })), { account: null, reason: null, waitUntil: null });
  });

  it('keeps the current account while under the threshold, even when an earlier one is free', () => {
    const c = choose(accts, { a: lim(0), b: lim(0.5) }, settings, { current: 'b', now: NOW });
    assert.deepEqual(bare(c), { account: 'b', reason: null, waitUntil: null });
  });

  it('moves on over the threshold, to a candidate with hysteresis headroom', () => {
    const limits = { a: lim(0.95), b: lim(0.85), c: lim(0.5) };
    const c = choose(accts, limits, settings, { current: 'a', now: NOW });
    assert.equal(c.account, 'c');
    assert.equal(c.reason, 'threshold');
  });

  it('moves off an account over the threshold at once: the cooldown is per account, not a gap between switches', () => {
    const limits = { a: lim(0.95), b: lim(0.1) };
    const opts = { current: 'a', now: NOW };
    assert.deepEqual(bare(choose(accts, limits, settings, opts)), { account: 'b', reason: 'threshold', waitUntil: null });
    assert.deepEqual(bare(choose(accts, { ...limits, a: lim(1) }, settings, opts)), { account: 'b', reason: 'limit', waitUntil: null });
  });

  it('allows an unknown account, ranks it behind a known one under least-used', () => {
    const limits = { a: lim(1), b: lim(null), c: lim(0.2) };
    assert.equal(choose(accts, limits, settings, { current: 'a', now: NOW }).account, 'b');
    assert.equal(choose(accts, limits, { ...settings, strategy: 'least-used' }, { current: 'a', now: NOW }).account, 'c');
  });

  it('skips disabled, signed-out and exhausted accounts; waits when none is left', () => {
    const list = [{ id: 'a', enabled: true, signedIn: true }, { id: 'b', enabled: false, signedIn: true }, { id: 'c', enabled: true, signedIn: false }];
    const reset = NOW + 600_000;
    const c = choose(list, { a: lim(1, { resetsAt: new Date(reset).toISOString() }) }, settings, { current: 'a', now: NOW });
    assert.deepEqual(bare(c), { account: null, reason: null, waitUntil: reset });
    // Past its reset it is usable again
    assert.equal(choose(list, { a: lim(1, { resetsAt: new Date(reset).toISOString() }) }, settings, { current: 'a', now: reset + 1 }).account, 'a');
  });

  it('a policy overrides the order and the threshold; a pinned account keeps it while it can run', () => {
    const policy = { id: 'p', projects: ['x'], order: ['c', 'b'], threshold: 50 };
    const limits = { a: lim(0.1), b: lim(0.1), c: lim(0.1) };
    assert.equal(choose(accts, limits, settings, { current: null, now: NOW, policy }).account, 'c');
    // 60% is over this policy's threshold, and `a` is outside its order
    assert.equal(choose(accts, { ...limits, c: lim(0.6) }, settings, { current: 'c', now: NOW, policy }).account, 'b');
    assert.equal(choose(accts, { ...limits, a: lim(0.99) }, settings, { current: 'b', now: NOW, pinned: 'a' }).account, 'a');
    assert.equal(choose(accts, { ...limits, a: lim(1) }, settings, { current: 'b', now: NOW, pinned: 'a', policy }).account, 'b');
  });
});

describe('claudio-accounts', () => {
  const run = async (args: string[], stdin = '') => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(
      ['--data-dir', join(root, 'cli-data'), ...args],
      { out: (t) => out.push(t), err: (t) => err.push(t), stdin: async () => stdin, prompt: async () => 'good-code' },
      { env: { ...env(), CLAUDE_CONFIG_DIR: defaultDir }, claude: FAKE },
    );
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('adds, lists as JSON, signs in, picks, runs with the account environment, removes', async () => {
    assert.equal((await run(['add', '--token', '-', '--alias', 'bot'], 'sk-ant-oat-zzz\n')).code, 0);
    assert.equal((await run(['add', '--token', 'sk-inline', '--alias', 'bad'])).code, 1);
    assert.equal((await run(['add'])).code, 0);
    const list = JSON.parse((await run(['list', '--json'])).out) as { id: string; kind: string; alias: string | null }[];
    assert.deepEqual(list.map((a) => a.kind), ['login', 'token', 'login']);
    const empty = list[2];
    assert.ok(empty);

    const signedIn = await run(['login', empty.id]);
    assert.equal(signedIn.code, 0, signedIn.err);
    assert.match(signedIn.out, /authorize\?state=x/);

    const status = JSON.parse((await run(['status', '--json'])).out) as { id: string; signedIn: boolean; email: string | null }[];
    assert.equal(status.find((a) => a.id === empty.id)?.email, `${empty.id}@example.com`);

    await run(['alias', empty.id, 'work']);
    await run(['disable', 'bot']);
    const pick = JSON.parse((await run(['pick', '--json'])).out) as { account: string };
    assert.notEqual(pick.account, list[1]?.id);

    const ran = await run(['run', 'work', '--', '-p', 'hi']);
    assert.equal(ran.code, 0);
    assert.equal((await run(['remove', 'work'])).code, 0);
    assert.equal((await run(['remove', 'work'])).code, 1);
  });
});

describe('models from initialize', () => {
  it('parses models[] into options with the id, description and effort levels', async () => {
    const dir = join(root, 'models-a');
    mkdirSync(dir, { recursive: true });
    const opts = { claude: FAKE, env: env() };
    const cache = new ModelCache(join(root, 'model-cache'), opts);
    const entry = await cache.entry({ id: 'a', kind: 'login', dir });
    assert.deepEqual(entry.models.map((m) => m.value), ['default', 'opus', 'haiku']);
    const opus = entry.models.find((m) => m.value === 'opus');
    assert.equal(opus?.resolvedModel, 'claude-opus-5-5');
    assert.equal(opus?.label, 'Opus');
    assert.equal(opus?.tier, 'strong');
    assert.deepEqual(opus?.supportedEffortLevels, ['low', 'medium', 'high', 'xhigh', 'max']);
    assert.equal(entry.models.find((m) => m.value === 'haiku')?.supportsEffort, false);
    assert.equal(entry.account.subscriptionType, 'Claude Max');
    assert.equal(entry.cliVersion, '2.1.300 (Claude Code)');
  });

  it('keeps one list per account: a token account lacks what the Max one has', async () => {
    const root2 = join(root, 'accts');
    // The default account's dir is the CLI's own config, which the process names with CLAUDE_CONFIG_DIR
    const s = new AccountStore({ dataDir: root2, defaultDir, claude: FAKE, env: { ...env(), CLAUDE_CONFIG_DIR: defaultDir } });
    const t = await s.add({ kind: 'token', alias: 'pro', secret: 'sk-ant-oat-x' });
    const pro = (await s.models(t.id)).map((m) => m.value);
    const max = (await s.models('default')).map((m) => m.value);
    assert.ok(!pro.includes('opus'));
    assert.ok(max.includes('opus'));
    // The default account was never identified: what initialize said about it fills the blanks
    const def = s.get('default');
    assert.equal(def.email, 'a@example.com');
    assert.equal(def.plan, 'Claude Max');
  });

  it('follows a new sign-in of the CLI instead of the account the cached list was read for', async () => {
    const root3 = join(root, 'relogin');
    const s = new AccountStore({ dataDir: root3, defaultDir, claude: FAKE, env: { ...env(), CLAUDE_CONFIG_DIR: defaultDir } });
    await s.models('default');
    assert.equal(s.get('default').email, 'a@example.com');
    // `claude auth login` again in the same dir, as someone else
    writeFileSync(join(defaultDir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'b@example.com', organizationName: 'B' } }));
    assert.equal(s.get('default').email, 'b@example.com', 'the list shows who the CLI is signed in as now');
    const count = (): number => readFileSync(join(defaultDir, 'initialize-count'), 'utf8').length;
    const before = count();
    await s.models('default');
    assert.equal(count(), before + 1, 'the cached list of the previous account is read again');
  });

  it('serves the cache until the CLI version or the plan moves', async () => {
    const dir = join(root, 'models-b');
    mkdirSync(dir, { recursive: true });
    const ref = { id: 'b', kind: 'login' as const, dir };
    const count = (): number => readFileSync(join(dir, 'initialize-count'), 'utf8').length;
    const at = (version: string): ModelCache => new ModelCache(join(root, 'model-cache-b'), { claude: FAKE, env: { ...env(), FAKE_CLAUDE_VERSION: version } });
    await at('1.0.0').models(ref);
    await at('1.0.0').models(ref, { plan: 'max' });
    assert.equal(count(), 1);
    await at('1.0.1').models(ref);
    assert.equal(count(), 2);
    await at('1.0.1').models(ref, { plan: 'pro' });
    assert.equal(count(), 3);
    await at('1.0.1').models(ref, { refresh: true });
    assert.equal(count(), 4);
  });

  it('counts a list read under another CLI version as none once the running version is known', async () => {
    const dir = join(root, 'models-c');
    mkdirSync(dir, { recursive: true });
    const ref = { id: 'c', kind: 'login' as const, dir };
    const at = (version: string): ModelCache => new ModelCache(join(root, 'model-cache-c'), { claude: FAKE, env: { ...env(), FAKE_CLAUDE_VERSION: version } });
    await at('1.0.0').models(ref);
    const updated = at('1.0.1');
    assert.ok(updated.cached('c'), 'before the version is known, the stored list stands');
    await updated.learnVersion();
    assert.equal(updated.cached('c'), null, 'read under 1.0.0, it is not the list of 1.0.1');
    await updated.models(ref);
    assert.deepEqual(updated.cached('c')?.map((m) => m.value), ['default', 'opus', 'haiku']);
  });

  it('spawns one CLI for reads of the same account asked at once', async () => {
    const dir = join(root, 'models-d');
    mkdirSync(dir, { recursive: true });
    const ref = { id: 'd', kind: 'login' as const, dir };
    const cache = new ModelCache(join(root, 'model-cache-d'), { claude: FAKE, env: env() });
    const [a, b] = await Promise.all([cache.models(ref), cache.models(ref)]);
    assert.deepEqual(a, b);
    assert.equal(readFileSync(join(dir, 'initialize-count'), 'utf8').length, 1);
  });

  it('warms the lists again after a CLI update when asked to check the version', async () => {
    const root4 = join(root, 'warm-version');
    const base = { ...env(), CLAUDE_CONFIG_DIR: defaultDir, FAKE_CLAUDE_VERSION: '3.0.0 (Claude Code)' };
    const s = new AccountStore({ dataDir: root4, defaultDir, claude: FAKE, env: base });
    const count = (): number => readFileSync(join(defaultDir, 'initialize-count'), 'utf8').length;
    await s.warmModels({ checkVersion: true });
    const before = count();
    assert.ok(s.cachedModels('default'));
    await s.warmModels({ checkVersion: true });
    assert.equal(count(), before, 'nothing moved, nothing is read');
    base.FAKE_CLAUDE_VERSION = '3.0.1 (Claude Code)';
    await s.warmModels();
    assert.equal(count(), before, 'without the check, the version is not asked');
    await s.warmModels({ checkVersion: true });
    assert.equal(count(), before + 1, 'the new CLI has its list read');
    assert.ok(s.cachedModels('default'));
  });

  it('refuses an answer that is not an object', () => {
    assert.throws(() => parseInitialize(null), /no object/);
    assert.deepEqual(parseInitialize({}).models, []);
  });
});

describe('the store against reads of its own file', () => {
  it('an account being added survives the reloads every request makes while it is written', async () => {
    const own = mkdtempSync(join(tmpdir(), 'accounts-reload-'));
    try {
      const s = new AccountStore({ dataDir: join(own, 'data'), defaultDir, claude: FAKE, env: env() });
      await s.add({ kind: 'token', alias: 'first', secret: 'sk-first' });
      let done = false;
      const adding = s.add({ kind: 'token', alias: 'second', secret: 'sk-second' }).finally(() => (done = true));
      // GET /accounts re-reads the file: one such request on every turn of the loop while the add is under way
      while (!done) {
        s.reload();
        await new Promise((r) => setImmediate(r));
      }
      const second = await adding;
      s.reload();
      assert.ok(s.list().some((a) => a.id === second.id), 'the new account is listed');
      assert.ok(readFileSync(join(own, 'data', 'accounts.json'), 'utf8').includes(second.id), 'and written');
    } finally {
      rmSync(own, { recursive: true, force: true });
    }
  });

  it('saves that overlap land in the order they were made, so the file ends with the latest state', async () => {
    const own = mkdtempSync(join(tmpdir(), 'accounts-order-'));
    try {
      const s = new AccountStore({ dataDir: join(own, 'data'), defaultDir, claude: FAKE, env: env() });
      const made = await Promise.all(['a', 'b', 'c', 'd'].map((alias) => s.add({ kind: 'token', alias, secret: `sk-${alias}` })));
      const file = readFileSync(join(own, 'data', 'accounts.json'), 'utf8');
      for (const a of made) assert.ok(file.includes(a.id), `${a.alias ?? a.id} is in the file`);
    } finally {
      rmSync(own, { recursive: true, force: true });
    }
  });

  it('an account removed while others list the accounts goes whole, its dir and its record', async () => {
    const own = mkdtempSync(join(tmpdir(), 'accounts-remove-'));
    try {
      const s = new AccountStore({ dataDir: join(own, 'data'), defaultDir, claude: FAKE, env: env() });
      // Several rounds: a listing has to land while `rm` walks the dir, which one round may miss
      for (let round = 0; round < 10; round += 1) {
        const a = await s.add({ kind: 'token', alias: `gone-${String(round)}`, secret: 'sk-gone' });
        const dir = s.ref(a.id).dir;
        // Every request lists the accounts, and a listing brings each account's links up to date
        let removed = false;
        const listing = (async () => {
          while (!removed) {
            s.list();
            await new Promise((r) => setImmediate(r));
          }
        })();
        try {
          await s.remove(a.id);
        } finally {
          removed = true;
          await listing;
        }
        assert.equal(existsSync(dir), false, 'the dir is gone');
        s.reload();
        assert.ok(!s.list().some((x) => x.id === a.id), 'and so is the record');
      }
    } finally {
      rmSync(own, { recursive: true, force: true });
    }
  });
});
