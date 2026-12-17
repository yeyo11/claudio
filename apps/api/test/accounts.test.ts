import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { Core, loadConfig } from '@claudio/core';
import type { Account, AccountConfig, AccountConfigPlan, AccountConfigResult, AccountLoginSession, AuthStatus, AccountsSettings, CliCanaryStatus, RotationEvent, RotationPolicy, UsageHistoryPoint } from '@claudio/shared';
import { AccountLogins } from '../src/account-logins.ts';
import { buildApp } from '../src/app.ts';

// The accounts over HTTP, against the accounts package's fake `claude`, which honours
// CLAUDE_CONFIG_DIR and signs in when it is handed `good-code`.
const FAKE_CLAUDE = join(import.meta.dirname, '../../../packages/accounts/test/fake-claude.mjs');
const json = (body: unknown) => ({ payload: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

let app: FastifyInstance;
let core: Core;
let root: string;

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'claudio-api-accounts-'));
  core = new Core(
    loadConfig({
      CLAUDE_BIN: FAKE_CLAUDE,
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      CLAUDIO_WORKSPACE_DIR: join(root, 'workspace'),
      CLAUDIO_DATA_DIR: join(root, 'data'),
    }),
  );
  app = await buildApp(core, { logLevel: 'silent', webDist: join(root, 'no-ui') });
});

after(async () => {
  await app.close();
  await core.shutdown();
});

const accounts = async (): Promise<Account[]> => (await app.inject('/api/accounts')).json<Account[]>();

async function untilEnded(id: string): Promise<AccountLoginSession> {
  for (let i = 0; i < 100; i += 1) {
    const session = (await app.inject(`/api/accounts/logins/${id}`)).json<AccountLoginSession>();
    if (session.endedAt) return session;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('the sign-in did not end');
}

async function untilUrl(id: string): Promise<AccountLoginSession> {
  for (let i = 0; i < 100; i += 1) {
    const session = (await app.inject(`/api/accounts/logins/${id}`)).json<AccountLoginSession>();
    if (session.url) return session;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('the CLI printed no URL');
}

test('the default account stays out of the list while it has no credential at all', async () => {
  assert.deepEqual(await accounts(), []);
  const auth = (await app.inject('/api/auth')).json<AuthStatus>();
  assert.equal(auth.inUse, null, 'no account can take work');
  assert.equal(auth.inUseReason, 'signed-out', 'and no credential is why');

  // Only a login account is signed in: it is the account in use, though the CLI's own login is empty
  const session = (await app.inject({ method: 'POST', url: '/api/accounts', ...json({ alias: 'work' }) })).json<AccountLoginSession>();
  await untilUrl(session.id);
  await app.inject({ method: 'POST', url: `/api/accounts/logins/${session.id}/code`, ...json({ code: 'good-code' }) });
  assert.equal((await untilEnded(session.id)).state, 'succeeded');
  assert.deepEqual((await accounts()).map((a) => a.id), [session.accountId]);
  const inUse = (await app.inject('/api/auth')).json<AuthStatus>().inUse;
  assert.equal(inUse?.id, session.accountId);
  assert.equal(inUse?.label, 'work');
  assert.equal((await app.inject('/api/auth')).json<AuthStatus>().inUseReason, null, 'nothing to explain while an account is in use');
  assert.ok(inUse?.checkedAt, 'a sign-in that succeeded is a check');
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/accounts/${session.accountId}` })).statusCode, 200);
});

test('the default account answers by id while it has no credential: its models and its settings, though it stays out of the list', async () => {
  // Before the first sign-in the setup assistant reads the CLI's own login here (accounts.md): a
  // read by id is not a listing, so the ghost `list()` leaves out is still a 200 at its own routes
  assert.deepEqual(await accounts(), []);
  const models = await app.inject('/api/accounts/default/models?refresh=1');
  assert.equal(models.statusCode, 200, models.body);
  assert.ok(Array.isArray(models.json()), 'the CLI is asked for its models');
  const patched = await app.inject({ method: 'PATCH', url: '/api/accounts/default', ...json({ enabled: true }) });
  assert.equal(patched.statusCode, 200, patched.body);
  assert.deepEqual(await accounts(), [], 'and the list still leaves it out');
});

test('the default account is listed first once it has credentials, and the list is the store\'s listed accounts', async () => {
  mkdirSync(join(root, 'claude'), { recursive: true });
  writeFileSync(join(root, 'claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'a', refreshToken: 'r' } }));
  const list = await accounts();
  assert.equal(list[0]?.id, 'default');
  assert.equal(list[0]?.kind, 'login');
  assert.deepEqual(list, core.accounts.list());
  assert.equal((await app.inject({ method: 'POST', url: '/api/accounts/default/login' })).statusCode, 201, 'the sign-in route works on the CLI\'s own login');
});

test('signing the CLI\'s own login in clears a token Claudio kept, which would beat the new credentials', async () => {
  await core.setCredentials({ oauthToken: 'sk-ant-oat01-kept' });
  assert.equal((await core.system(true)).auth.tokenSource, 'wrapper-oauth-token');
  const session = (await app.inject({ method: 'POST', url: '/api/accounts/default/login' })).json<AccountLoginSession>();
  assert.equal(session.accountId, 'default');
  await untilUrl(session.id);
  await app.inject({ method: 'POST', url: `/api/accounts/logins/${session.id}/code`, ...json({ code: 'good-code' }) });
  assert.equal((await untilEnded(session.id)).state, 'succeeded');
  assert.notEqual((await core.system(true)).auth.tokenSource, 'wrapper-oauth-token');
  assert.ok(core.accounts.get('default').checkedAt);
});

test('signing the CLI\'s own login in clears an API key Claudio kept, which would keep precedence over the new login', async () => {
  await core.setCredentials({ apiKey: 'sk-ant-api03-kept' });
  assert.equal((await core.system(true)).auth.tokenSource, 'wrapper-api-key');
  const session = (await app.inject({ method: 'POST', url: '/api/accounts/default/login' })).json<AccountLoginSession>();
  await untilUrl(session.id);
  await app.inject({ method: 'POST', url: `/api/accounts/logins/${session.id}/code`, ...json({ code: 'good-code' }) });
  assert.equal((await untilEnded(session.id)).state, 'succeeded');
  assert.notEqual((await core.system(true)).auth.tokenSource, 'wrapper-api-key');
});

test('the free check of the account in use runs once per 30 minutes even when it cannot confirm the credential', async () => {
  const original = core.accounts.check.bind(core.accounts);
  let checks = 0;
  // An API key is never confirmed by get_usage, so checkedAt stays as it was
  core.accounts.check = (async () => {
    checks += 1;
    return 'unknown';
  }) as typeof core.accounts.check;
  const settle = () => new Promise((r) => setTimeout(r, 20));
  try {
    await core.setCredentials({ apiKey: 'sk-ant-api03-unconfirmable' });
    await core.accounts.markChecked('default', Date.now() - 31 * 60_000);
    await core.providers.refresh({ only: ['claude-code'] });
    await settle();
    await core.providers.refresh({ only: ['claude-code'] });
    await settle();
    assert.equal(checks, 1, 'a second refresh inside the window does not check again');
    await core.setCredentials({ apiKey: 'sk-ant-api03-replaced' });
    await core.providers.refresh({ only: ['claude-code'] });
    await settle();
    assert.equal(checks, 2, 'a changed credential is checked again at once');
  } finally {
    core.accounts.check = original;
    await core.clearCredentials();
  }
});

test('a token account needs an alias and a secret, keeps the secret in a 0600 file and never answers it back', async () => {
  const bad = await app.inject({ method: 'POST', url: '/api/accounts/token', ...json({ kind: 'token', secret: 's' }) });
  assert.equal(bad.statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/accounts/token', ...json({ kind: 'login', alias: 'x', secret: 's' }) })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/accounts/token', ...json({ kind: 'token', alias: 'ci' }) })).statusCode, 400);

  const secret = 'sk-ant-oat01-very-secret';
  const created = await app.inject({ method: 'POST', url: '/api/accounts/token', ...json({ kind: 'token', alias: 'ci', secret }) });
  assert.equal(created.statusCode, 201);
  const account = created.json<Account>();
  assert.equal(account.kind, 'token');
  assert.equal(account.alias, 'ci');
  assert.equal(account.signedIn, true);
  assert.ok(!created.payload.includes(secret));
  assert.ok(!(await app.inject('/api/accounts')).payload.includes(secret));

  const dir = core.accounts.ref(account.id).dir;
  const files = readdirSync(dir).filter((f) => statSync(join(dir, f)).isFile() && (statSync(join(dir, f)).mode & 0o777) === 0o600);
  assert.ok(files.length >= 1, 'the secret sits in a 0600 file of the account dir');

  const taken = await app.inject({ method: 'POST', url: '/api/accounts/token', ...json({ kind: 'api-key', alias: 'ci', secret: 'k' }) });
  assert.equal(taken.statusCode, 400);
});

test('PATCH renames and disables, and DELETE removes the account and its dir', async () => {
  const { id } = (await app.inject({ method: 'POST', url: '/api/accounts/token', ...json({ kind: 'api-key', alias: 'spare', secret: 'k' }) })).json<Account>();
  const dir = core.accounts.ref(id).dir;
  assert.equal(existsSync(dir), true);

  const patched = await app.inject({ method: 'PATCH', url: `/api/accounts/${id}`, ...json({ alias: 'spare 2', enabled: false }) });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json<Account>().alias, 'spare 2');
  assert.equal(patched.json<Account>().enabled, false);
  // A token account has no identity to fall back on
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/accounts/${id}`, ...json({ alias: null }) })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/accounts/${id}`, ...json({}) })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/accounts/nope', ...json({ enabled: true }) })).statusCode, 404);

  assert.equal((await app.inject({ method: 'DELETE', url: `/api/accounts/${id}` })).statusCode, 200);
  assert.equal(existsSync(dir), false);
  assert.ok(!(await accounts()).some((a) => a.id === id));
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/accounts/${id}` })).statusCode, 404);
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/accounts/default' })).statusCode, 400);
});

test('a login account answers a sign-in: the URL, the code, and the account once signed in', async () => {
  const started = await app.inject({ method: 'POST', url: '/api/accounts', ...json({}) });
  assert.equal(started.statusCode, 201);
  const session = started.json<AccountLoginSession>();
  assert.equal(session.account, null);
  assert.ok((await accounts()).some((a) => a.id === session.accountId), 'the account exists while it signs in');

  const waiting = await untilUrl(session.id);
  assert.equal(waiting.url, 'https://claude.example/authorize?state=x');
  assert.equal(waiting.state, 'waiting-for-person');

  assert.equal((await app.inject({ method: 'POST', url: `/api/accounts/logins/${session.id}/code`, ...json({}) })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: `/api/accounts/logins/${session.id}/code`, ...json({ code: 'good-code' }) })).statusCode, 200);

  const ended = await untilEnded(session.id);
  assert.equal(ended.state, 'succeeded');
  assert.equal(ended.account?.signedIn, true);
  assert.match(ended.account?.email ?? '', /@example\.com$/);
  assert.equal((await app.inject({ method: 'POST', url: `/api/accounts/logins/${session.id}/code`, ...json({ code: 'x' }) })).statusCode, 409);
  assert.equal((await app.inject('/api/accounts/logins/nope')).statusCode, 404);
});

test('a sign-in that fails or is cancelled takes its empty account away again', async () => {
  const failing = (await app.inject({ method: 'POST', url: '/api/accounts', ...json({}) })).json<AccountLoginSession>();
  await untilUrl(failing.id);
  await app.inject({ method: 'POST', url: `/api/accounts/logins/${failing.id}/code`, ...json({ code: 'wrong' }) });
  const failed = await untilEnded(failing.id);
  assert.equal(failed.state, 'failed');
  assert.ok(!(await accounts()).some((a) => a.id === failing.accountId));

  const cancelling = (await app.inject({ method: 'POST', url: '/api/accounts', ...json({}) })).json<AccountLoginSession>();
  await untilUrl(cancelling.id);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/accounts/logins/${cancelling.id}` })).statusCode, 200);
  const cancelled = await untilEnded(cancelling.id);
  assert.equal(cancelled.state, 'cancelled');
  assert.ok(!(await accounts()).some((a) => a.id === cancelling.accountId));
});

test('a new sign-in as a Claude account that is already here is not kept, and names the account it is', async () => {
  const signIn = async (code: string): Promise<AccountLoginSession> => {
    const started = (await app.inject({ method: 'POST', url: '/api/accounts', ...json({}) })).json<AccountLoginSession>();
    await untilUrl(started.id);
    await app.inject({ method: 'POST', url: `/api/accounts/logins/${started.id}/code`, ...json({ code }) });
    return untilEnded(started.id);
  };
  const first = await signIn('as:uuid-dup');
  assert.equal(first.state, 'succeeded');

  const again = await signIn('as:uuid-dup');
  assert.equal(again.state, 'duplicate');
  assert.equal(again.account?.id, first.accountId, 'the account already here is named');
  const list = await accounts();
  assert.ok(!list.some((a) => a.id === again.accountId), 'the duplicate is no second account');
  assert.ok(!existsSync(join(root, 'data', 'accounts', again.accountId)), 'and what its sign-in wrote is gone');
  assert.equal(list.find((a) => a.id === first.accountId)?.sameAs, undefined, 'the account that stays has no twin left');

  // Another Claude account is added as always
  const other = await signIn('as:uuid-other');
  assert.equal(other.state, 'succeeded');
  for (const id of [first.accountId, other.accountId]) assert.equal((await app.inject({ method: 'DELETE', url: `/api/accounts/${id}` })).statusCode, 200);
});

test('settings read as the defaults, merge on PUT and refuse what is out of range', async () => {
  const defaults = (await app.inject('/api/accounts/settings')).json<AccountsSettings>();
  assert.equal(defaults.rotateOnLimit, true);

  const saved = await app.inject({ method: 'PUT', url: '/api/accounts/settings', ...json({ rotateOnLimit: false, threshold: 80 }) });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json<AccountsSettings>().rotateOnLimit, false);
  assert.equal(saved.json<AccountsSettings>().threshold, 80);
  assert.equal((await app.inject('/api/accounts/settings')).json<AccountsSettings>().threshold, 80);

  assert.equal((await app.inject({ method: 'PUT', url: '/api/accounts/settings', ...json({ threshold: 10 }) })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PUT', url: '/api/accounts/settings', ...json({ strategy: 'random' }) })).statusCode, 400);
  assert.equal((await app.inject('/api/accounts/settings')).json<AccountsSettings>().threshold, 80);
});

test('policies are created, replaced and deleted, and one project has one policy', async () => {
  const created = await app.inject({ method: 'POST', url: '/api/accounts/policies', ...json({ projects: ['p1'], order: ['default'], threshold: 70 }) });
  assert.equal(created.statusCode, 201);
  const policy = created.json<RotationPolicy>();
  assert.deepEqual(policy.projects, ['p1']);

  assert.equal((await app.inject({ method: 'POST', url: '/api/accounts/policies', ...json({ projects: ['p1'] }) })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/accounts/policies', ...json({ projects: ['p2'], order: ['ghost'] }) })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/accounts/policies', ...json({ projects: [] }) })).statusCode, 400);

  const replaced = await app.inject({ method: 'PUT', url: `/api/accounts/policies/${policy.id}`, ...json({ projects: ['p1', 'p3'] }) });
  assert.equal(replaced.statusCode, 200);
  assert.deepEqual(replaced.json<RotationPolicy>().projects, ['p1', 'p3']);
  assert.equal(replaced.json<RotationPolicy>().order, undefined);
  assert.equal((await app.inject('/api/accounts/policies')).json<RotationPolicy[]>().length, 1);
  assert.equal((await app.inject({ method: 'PUT', url: '/api/accounts/policies/nope', ...json({ projects: ['p9'] }) })).statusCode, 404);

  assert.equal((await app.inject({ method: 'DELETE', url: `/api/accounts/policies/${policy.id}` })).statusCode, 200);
  assert.deepEqual((await app.inject('/api/accounts/policies')).json(), []);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/accounts/policies/${policy.id}` })).statusCode, 404);
});

test('usage history and events are read from their tables, oldest first, with filters', async () => {
  core.db.appendUsagePoints([
    { account: 'default', window: 'five_hour', at: '2026-10-01T10:00:00.000Z', pct: 10 },
    { account: 'default', window: 'five_hour', at: '2026-10-01T11:00:00.000Z', pct: 40 },
    { account: 'default', window: 'seven_day', at: '2026-10-01T11:00:00.000Z', pct: 5 },
  ]);
  const all = (await app.inject('/api/accounts/usage-history?account=default')).json<UsageHistoryPoint[]>();
  assert.equal(all.length, 3);
  assert.deepEqual(all.filter((p) => p.window === 'five_hour').map((p) => p.pct), [10, 40]);
  const week = (await app.inject('/api/accounts/usage-history?window=seven_day')).json<UsageHistoryPoint[]>();
  assert.deepEqual(week.map((p) => p.pct), [5]);
  const since = (await app.inject('/api/accounts/usage-history?since=2026-10-01T10:30:00.000Z&window=five_hour')).json<UsageHistoryPoint[]>();
  assert.deepEqual(since.map((p) => p.pct), [40]);
  assert.equal((await app.inject('/api/accounts/usage-history?window=hour')).statusCode, 400);
  assert.equal((await app.inject('/api/accounts/usage-history?limit=0')).statusCode, 400);
  assert.equal((await app.inject('/api/accounts/usage-history?since=yesterday')).statusCode, 400);

  core.db.appendRotationEvent({ ts: '2026-10-01T12:00:00.000Z', event: 'switch', from: 'default', to: 'acc-1', reason: 'limit', detail: 'a chat', data: { chatId: 'c1' } });
  core.db.appendRotationEvent({ ts: '2026-10-01T13:00:00.000Z', event: 'wait', from: 'acc-1', to: null, reason: 'no-account', detail: null, data: null });
  const events = (await app.inject('/api/accounts/events')).json<RotationEvent[]>();
  assert.deepEqual(events.map((e) => e.event), ['switch', 'wait']);
  assert.equal(events[0]?.data?.chatId, 'c1');
  assert.deepEqual((await app.inject('/api/accounts/events?limit=1')).json<RotationEvent[]>().map((e) => e.event), ['wait']);
  assert.equal((await app.inject('/api/accounts/events?limit=x')).statusCode, 400);
});

test("a chat's token reads the accounts but changes none, and cannot read a sign-in", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claudio-api-accounts-sec-'));
  mkdirSync(join(dir, 'claude')); // the fake CLI writes its probe counter there
  // A credential, so the CLI's own login is an account whose models a reader may list
  writeFileSync(join(dir, 'claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'a', refreshToken: 'r' } }));
  const secured = new Core(
    loadConfig({ CLAUDE_BIN: FAKE_CLAUDE, CLAUDE_CONFIG_DIR: join(dir, 'claude'), CLAUDIO_WORKSPACE_DIR: join(dir, 'workspace'), CLAUDIO_DATA_DIR: join(dir, 'data') }),
  );
  const guarded = await buildApp(secured, { logLevel: 'silent', webDist: join(dir, 'no-ui') });
  try {
    const { token: owner } = (await guarded.inject({ method: 'POST', url: '/api/security/token', ...json({}) })).json<{ token: string }>();
    await guarded.inject({ method: 'PUT', url: '/api/security/auth', ...json({ mode: 'token' }) });
    const chat = secured.security.chatTokens.mint('chat-42');
    const as = (token: string, body?: unknown) => ({
      remoteAddress: '127.0.0.1',
      headers: { host: '127.0.0.1:34331', authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });

    for (const url of ['/api/accounts', '/api/accounts/settings', '/api/accounts/policies', '/api/accounts/usage-history', '/api/accounts/events', '/api/accounts/model-fallbacks', '/api/accounts/default/models', '/api/accounts/canary']) {
      assert.equal((await guarded.inject({ url, ...as(chat) })).statusCode, 200, url);
    }
    const created = await guarded.inject({ method: 'POST', url: '/api/accounts/token', ...as(owner, { kind: 'token', alias: 'ci', secret: 's' }) });
    assert.equal(created.statusCode, 201);
    const id = created.json<Account>().id;

    const denied: Array<[string, string, unknown]> = [
      ['POST', '/api/accounts', {}],
      ['POST', '/api/accounts/token', { kind: 'token', alias: 'x', secret: 's' }],
      ['GET', '/api/accounts/logins/any', undefined],
      ['POST', '/api/accounts/logins/any/code', { code: 'c' }],
      ['DELETE', '/api/accounts/logins/any', undefined],
      ['PATCH', `/api/accounts/${id}`, { enabled: false }],
      ['DELETE', `/api/accounts/${id}`, undefined],
      ['POST', '/api/accounts/refresh', undefined],
      ['POST', '/api/accounts/canary/run', undefined],
      ['POST', `/api/accounts/${id}/refresh`, undefined],
      ['PUT', '/api/accounts/settings', { threshold: 80 }],
      ['PUT', '/api/accounts/model-fallbacks', { fallbacks: [] }],
      ['POST', '/api/accounts/policies', { projects: ['p'], preferred: 'default', reserve: { percent: 10 }, strictConfig: true }],
      ['PUT', '/api/accounts/policies/any', { projects: ['p'], reserve: { percent: 10 } }],
      ['DELETE', '/api/accounts/policies/any', undefined],
      ['PUT', `/api/accounts/${id}/config`, { mode: 'independent' }],
      ['POST', `/api/accounts/${id}/config/items/agent-memory`, { use: 'shared' }],
    ];
    // A chat's token reads an account's configuration and the plans, and changes none of it
    for (const url of [`/api/accounts/${id}/config`, `/api/accounts/${id}/config/plan?mode=independent`, `/api/accounts/${id}/config/items/agent-memory/plan`]) {
      assert.equal((await guarded.inject({ url, ...as(chat) })).statusCode, 200, url);
    }
    for (const [method, url, body] of denied) {
      const res = await guarded.inject({ method: method as 'GET', url, ...as(chat, body) });
      assert.equal(res.statusCode, 403, `${method} ${url}`);
    }
    assert.ok(secured.accounts.list().some((a) => a.id === id), 'nothing the chat tried changed the accounts');
    assert.equal(secured.accounts.configOf(id)?.mode, 'shared', 'nor its configuration mode');
  } finally {
    await guarded.close();
    await secured.shutdown();
  }
});

test('the API serves the configuration mode and the state of each item, plans a switch and applies it', async () => {
  const claudeDir = join(root, 'claude');
  mkdirSync(join(claudeDir, 'agents'), { recursive: true });
  writeFileSync(join(claudeDir, 'CLAUDE.md'), 'be brief');
  const created = await app.inject({ method: 'POST', url: '/api/accounts/token', ...json({ kind: 'token', alias: 'modes', secret: 's' }) });
  const { id } = created.json<Account>();
  try {
    const listed = (await accounts()).find((a) => a.id === id);
    assert.equal(listed?.config?.mode, 'shared', 'a new account takes the install default');
    assert.equal(listed?.config?.items.find((i) => i.name === 'CLAUDE.md')?.state, 'linked');
    assert.equal(listed?.config?.items.find((i) => i.name === 'projects')?.class, 'history');
    const config = (await app.inject(`/api/accounts/${id}/config`)).json<AccountConfig>();
    assert.deepEqual(config, listed?.config);
    assert.equal((await app.inject('/api/accounts/default/config')).statusCode, 400, 'the default account has no mode');
    assert.equal((await app.inject('/api/accounts/acc-nope/config')).statusCode, 404);

    const plan = (await app.inject(`/api/accounts/${id}/config/plan?mode=independent&start=empty`)).json<AccountConfigPlan>();
    assert.deepEqual(plan.steps.filter((s) => s.action === 'unlink').map((s) => s.name).sort(), ['CLAUDE.md', 'agents']);
    assert.equal((await app.inject(`/api/accounts/${id}/config/plan?mode=elsewhere`)).statusCode, 400);
    assert.equal((await app.inject({ method: 'PUT', url: `/api/accounts/${id}/config`, ...json({ mode: 'shared', start: 'empty' }) })).statusCode, 400);

    const applied = await app.inject({ method: 'PUT', url: `/api/accounts/${id}/config`, ...json({ mode: 'independent', start: 'empty' }) });
    assert.equal(applied.statusCode, 200);
    const result = applied.json<AccountConfigResult>();
    assert.equal(result.account.config?.mode, 'independent');
    assert.equal(result.account.config?.items.find((i) => i.name === 'CLAUDE.md')?.state, 'absent');
    assert.equal(readFileSync(join(claudeDir, 'CLAUDE.md'), 'utf8'), 'be brief', 'the default dir is untouched');

    const back = (await app.inject({ method: 'PUT', url: `/api/accounts/${id}/config`, ...json({ mode: 'shared' }) })).json<AccountConfigResult>();
    assert.equal(back.account.config?.items.find((i) => i.name === 'CLAUDE.md')?.state, 'linked');
    assert.equal(back.account.config?.state, 'ok');
    assert.equal((await app.inject({ method: 'POST', url: `/api/accounts/${id}/config/items/nonsense`, ...json({ use: 'shared' }) })).statusCode, 400);

    const settings = await app.inject({ method: 'PUT', url: '/api/accounts/settings', ...json({ newAccountConfig: 'independent' }) });
    assert.equal(settings.json<AccountsSettings>().newAccountConfig, 'independent');
    assert.equal((await app.inject({ method: 'PUT', url: '/api/accounts/settings', ...json({ newAccountConfig: 'both' }) })).statusCode, 400);
    await app.inject({ method: 'PUT', url: '/api/accounts/settings', ...json({ newAccountConfig: 'shared' }) });
  } finally {
    await app.inject({ method: 'DELETE', url: `/api/accounts/${id}` });
  }
});

test('refreshing reads the CLI itself and answers the plan, the per-model limits and the credits', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/accounts/refresh' });
  assert.equal(res.statusCode, 200);
  const { accounts: list, failed } = res.json<{ accounts: Account[]; failed: unknown[] }>();
  assert.deepEqual(failed, []);
  const fresh = list.find((a) => a.id === 'default');
  assert.equal(fresh?.limits?.source, 'cli');
  assert.equal(fresh?.limits?.cli?.plan, 'max');
  assert.equal(fresh?.limits?.cli?.scoped[0]?.model, 'Fable');
  assert.equal(fresh?.limits?.cli?.credits?.enabled, false);
  assert.deepEqual(await accounts(), list, 'GET /accounts serves what the refresh stored');
});

test('refreshing one account answers it, and an unknown one is a 404', async () => {
  const id = (await core.accounts.add({ kind: 'login' })).id;
  const res = await app.inject({ method: 'POST', url: `/api/accounts/${id}/refresh` });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json<Account>().plan, 'max');
  assert.equal((await app.inject({ method: 'POST', url: '/api/accounts/nope/refresh' })).statusCode, 404);
});

test('an api-key account refreshes to a reading that says it has no subscription limits', async () => {
  // A gateway or cloud backend in the environment the suite runs in (an agent's ANTHROPIC_BASE_URL)
  // makes the key none of Anthropic's to judge, so the account would not be checked at all
  const backends = ['ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'] as const;
  const saved = backends.map((name) => [name, process.env[name]] as const);
  for (const name of backends) delete process.env[name];
  const created = await app.inject({ method: 'POST', url: '/api/accounts/token', ...json({ kind: 'api-key', alias: 'a-key', secret: 'sk-ant-api-r' }) });
  // The key itself is asked of Anthropic: a test never reaches the network
  const original = core.accounts.check.bind(core.accounts);
  const asked: string[] = [];
  core.accounts.check = (async (id: string) => {
    asked.push(id);
    await core.accounts.markAuthFailed(id);
    return 'refused';
  }) as typeof core.accounts.check;
  try {
    const id = created.json<Account>().id;
    const res = await app.inject({ method: 'POST', url: `/api/accounts/${id}/refresh` });
    assert.equal(res.json<Account>().limits?.cli?.available, false);
    assert.deepEqual(asked, [id], 'a key account is checked on refresh');
    assert.equal(res.json<Account>().signInState, 'expired', 'a refused key answers the account as expired');
  } finally {
    core.accounts.check = original;
    for (const [name, value] of saved) if (value !== undefined) process.env[name] = value;
  }
});

test('a sign-in nobody finishes in time ends as expired, not cancelled, and an account that never signed in goes', async () => {
  const logins = new AccountLogins(core.accounts, FAKE_CLAUDE, undefined, { expiresMs: 400 });
  try {
    const session = await logins.start({});
    for (let i = 0; i < 100 && !logins.get(session.id).endedAt; i += 1) await new Promise((r) => setTimeout(r, 50));
    const ended = logins.get(session.id);
    assert.equal(ended.state, 'expired');
    assert.ok(!(await accounts()).some((a) => a.id === session.accountId));
  } finally {
    logins.close();
  }
});

test('refreshing an account whose CLI cannot run answers 502 accounts.check-failed', async (t) => {
  const id = (await core.accounts.add({ kind: 'login' })).id;
  t.mock.method(core.accounts, 'fetchUsage', () => Promise.reject(new Error('the CLI did not answer get_usage in time')));
  const res = await app.inject({ method: 'POST', url: `/api/accounts/${id}/refresh` });
  assert.equal(res.statusCode, 502);
  assert.equal(res.json<{ code: string }>().code, 'accounts.check-failed');
});

test('the settings take a preferred account and an order, validated, and new work starts on the preferred one', async () => {
  const alpha = (await app.inject({ method: 'POST', url: '/api/accounts/token', ...json({ kind: 'api-key', alias: 'pref-alpha', secret: 'sk-ant-api03-alpha' }) })).json<Account>();
  const beta = (await app.inject({ method: 'POST', url: '/api/accounts/token', ...json({ kind: 'api-key', alias: 'pref-beta', secret: 'sk-ant-api03-beta' }) })).json<Account>();
  const put = (body: Partial<AccountsSettings>) => app.inject({ method: 'PUT', url: '/api/accounts/settings', ...json(body) });
  try {
    assert.equal((await put({ preferred: 'acc-nope' })).statusCode, 400);
    assert.equal((await put({ order: [alpha.id] })).statusCode, 400, 'every enabled account must be named');
    const ids = (await accounts()).map((a) => a.id);
    const ordered = (await put({ order: [beta.id, ...ids.filter((id) => id !== beta.id)] })).json<AccountsSettings>();
    assert.equal(ordered.order[0], beta.id);
    assert.equal((await put({ preferred: alpha.id })).json<AccountsSettings>().preferred, alpha.id);
    assert.equal((await app.inject('/api/accounts/settings')).json<AccountsSettings>().preferred, alpha.id);
    // One view: the status bar's /auth and the overview name the same account, the preferred one
    assert.equal((await app.inject('/api/auth')).json<AuthStatus>().inUse?.id, alpha.id);
    const overview = (await app.inject('/api/overview')).json<{ accounts: { inUse: { id: string } | null; settings: AccountsSettings } }>();
    assert.equal(overview.accounts.inUse?.id, alpha.id);
    assert.equal(overview.accounts.settings.preferred, alpha.id);
  } finally {
    await put({ preferred: null, order: [] });
    await app.inject({ method: 'DELETE', url: `/api/accounts/${alpha.id}` });
    await app.inject({ method: 'DELETE', url: `/api/accounts/${beta.id}` });
  }
});

test('removing an account a live chat runs on answers 409 account-in-use with the chat ids', async (t) => {
  const doomed = (await app.inject({ method: 'POST', url: '/api/accounts/token', ...json({ kind: 'api-key', alias: 'in-use', secret: 'sk-ant-api03-in-use' }) })).json<Account>();
  const live = t.mock.method(core.runtime, 'liveChatsOn', (account: string) => (account === doomed.id ? ['chat-live-1'] : []));
  const refused = await app.inject({ method: 'DELETE', url: `/api/accounts/${doomed.id}` });
  assert.equal(refused.statusCode, 409);
  const body = refused.json<{ error: string; code: string; chats: string[] }>();
  assert.deepEqual([body.code, body.chats], ['account-in-use', ['chat-live-1']]);
  assert.match(body.error, /live chat/);
  assert.ok((await accounts()).some((a) => a.id === doomed.id), 'it is still there');
  live.mock.restore();
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/accounts/${doomed.id}` })).statusCode, 200);
});

test('the canary route answers the status of the installed CLI, and a run asked for while none can start is a 409', async () => {
  const res = await app.inject('/api/accounts/canary');
  assert.equal(res.statusCode, 200);
  const status = res.json<CliCanaryStatus>();
  assert.equal(typeof status.running, 'boolean');
  assert.ok(status.version === null || typeof status.version === 'string');
  // Nothing read the CLI's version yet in this core, or a run is under way: either way a second one is refused
  if (status.version === null || status.running) assert.equal((await app.inject({ method: 'POST', url: '/api/accounts/canary/run' })).statusCode, 409);
});

test('a policy takes a preferred account, a reserve and strictConfig, and refuses what the rules cannot hold', async () => {
  const post = (body: unknown) => app.inject({ method: 'POST', url: '/api/accounts/policies', ...json(body) });
  const full = await post({ projects: ['rules1'], order: ['default'], preferred: 'default', reserve: { percent: 20 }, strictConfig: true });
  assert.equal(full.statusCode, 201, full.body);
  const policy = full.json<RotationPolicy>();
  assert.equal(policy.preferred, 'default');
  assert.deepEqual(policy.reserve, { percent: 20 });
  assert.equal(policy.strictConfig, true);
  assert.deepEqual((await app.inject('/api/accounts/policies')).json<RotationPolicy[]>().find((p) => p.id === policy.id), policy);

  // preferred outside order, a reserve out of range, a second reserve on the account, a bad boolean
  assert.equal((await post({ projects: ['rules2'], order: ['default'], preferred: 'ghost' })).statusCode, 400);
  assert.equal((await post({ projects: ['rules2'], order: ['default'], reserve: { percent: 31 } })).statusCode, 400);
  assert.equal((await post({ projects: ['rules2'], order: ['default'], reserve: { percent: 0 } })).statusCode, 400);
  assert.equal((await post({ projects: ['rules2'], order: ['default'], reserve: { percent: 10 } })).statusCode, 400);
  assert.equal((await post({ projects: ['rules2'], reserve: { percent: 10 } })).statusCode, 400);
  assert.equal((await post({ projects: ['rules2'], order: ['default'], strictConfig: 'yes' })).statusCode, 400);

  // A PUT replaces the whole rule: what it leaves out is gone
  const replaced = await app.inject({ method: 'PUT', url: `/api/accounts/policies/${policy.id}`, ...json({ projects: ['rules1'], order: ['default'] }) });
  assert.equal(replaced.statusCode, 200);
  assert.equal(replaced.json<RotationPolicy>().reserve, undefined);
  assert.equal(replaced.json<RotationPolicy>().preferred, undefined);
  assert.equal(replaced.json<RotationPolicy>().strictConfig, undefined);
  await app.inject({ method: 'DELETE', url: `/api/accounts/policies/${policy.id}` });
});
