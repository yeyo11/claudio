import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { applyProfile, collectProfile, WITHHELD, type ApplyOptions, type ApplyResult } from '../src/mesh/profile.ts';
import type { MeshProfile, MeshProfileItem } from '../src/mesh/protocol.ts';
import { account, canary, readJson, shared, SWITCHES, writeJson, type Account } from './mesh-profile-harness.ts';

/*
 * The person's profile on the core side (docs/mesh-profile.md): what is collected from the default
 * account, and how a received profile is applied to it through the CLI's commands and files, with
 * the switches, the guards, the withheld secrets and the canary deciding what may be written.
 */

const made: Account[] = [];
after(() => {
  for (const a of made) rmSync(a.root, { recursive: true, force: true });
});

function fresh(tag: string, cli: Parameters<typeof account>[1] = {}): Account {
  const a = account(tag, cli);
  made.push(a);
  return a;
}

const docs = () => {
  const store: Record<string, unknown> = {};
  return { store, list: () => ({ ...store }), write: async (name: string, value: unknown) => void (store[name] = value) };
};

function opts(a: Account, extra: Partial<ApplyOptions> = {}): ApplyOptions {
  return { configDir: a.configDir, stateFile: a.stateFile, exec: a.exec, canary: () => canary(), home: a.home, path: a.bin, deviceId: 'dev-me', ...extra };
}

const profile = (items: MeshProfileItem[], switches: Partial<MeshProfile['switches']> = {}): MeshProfile => ({ items, switches: { ...SWITCHES, ...switches } });

const outcome = (results: ApplyResult[], item: string): ApplyResult | undefined => results.find((r) => r.item === item);

test('collect reads what the default account wants, with the secrets inside definitions withheld and never a login', () => {
  const a = fresh('collect');
  const c = a.configDir;
  writeJson(join(c, 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'fmt@tools': [{ scope: 'user', version: '1.2.0', lastUpdated: '2026-12-01T00:00:00Z' }] } });
  writeJson(join(c, 'plugins', 'known_marketplaces.json'), { tools: { source: { source: 'github', repo: 'acme/tools' } } });
  writeJson(join(c, 'settings.json'), { model: 'opus', enabledPlugins: { 'fmt@tools': false }, env: { EDITOR: 'vim', GITHUB_TOKEN: 'ghp_secret' } });
  writeJson(a.stateFile, {
    numStartups: 4,
    mcpServers: {
      remote: { type: 'http', url: 'https://mcp.example', headers: { Authorization: 'Bearer abc' } },
      local: { command: 'node', args: ['s.js'], env: { API_KEY: 'k', MODE: 'x' } },
    },
    projects: { '/p': { mcpServers: { projectOnly: { command: 'x' } } } },
  });
  writeFileSync(join(c, 'CLAUDE.md'), '# me\n');
  mkdirSync(join(c, 'rules'), { recursive: true });
  writeFileSync(join(c, 'rules', 'style.md'), 'short lines\n');
  mkdirSync(join(c, 'skills', 'deploy'), { recursive: true });
  writeFileSync(join(c, 'skills', 'deploy', 'SKILL.md'), 'deploy it\n');
  writeFileSync(join(c, 'skills', 'deploy', 'logo.png'), Buffer.from([1, 0, 2]));
  writeJson(join(c, '.credentials.json'), {
    claudeAiOauth: { accessToken: 'login-access', refreshToken: 'login-refresh' },
    mcpOAuth: {
      'plain|aa': { serverName: 'plain', accessToken: 't1' },
      'rotating|bb': { serverName: 'rotating', accessToken: 't2', refreshToken: 'r2' },
      'stable|cc': { serverName: 'stable', accessToken: 't3', refreshToken: 'r3' },
      'emptied|dd': { serverName: 'emptied', accessToken: '' },
    },
  });
  const claudio = docs();
  claudio.store.guards = { rules: [1] };
  const { values, skipped } = collectProfile({ configDir: c, stateFile: a.stateFile, rotation: { 'rotating|bb': 'rotating', 'stable|cc': 'stable' }, claudio });

  assert.deepEqual(values.get('plugin:fmt@tools'), { version: '1.2.0', enabled: false, updated: '2026-12-01T00:00:00Z' });
  assert.deepEqual(values.get('marketplace:tools'), { source: 'acme/tools' });
  assert.deepEqual(values.get('mcp:remote'), { type: 'http', url: 'https://mcp.example', headers: { Authorization: WITHHELD } });
  assert.deepEqual(values.get('mcp:local'), { command: 'node', args: ['s.js'], env: { API_KEY: WITHHELD, MODE: 'x' } });
  assert.equal(values.has('mcp:projectOnly'), false, 'only user servers travel');
  assert.deepEqual(values.get('file:CLAUDE.md'), { text: '# me\n' });
  assert.deepEqual(values.get('file:rules/style.md'), { text: 'short lines\n' });
  assert.deepEqual(values.get('file:skills/deploy'), { files: { 'SKILL.md': 'deploy it\n' } });
  assert.ok(skipped.some((s) => s.item === 'file:skills/deploy' && s.reason.includes('not-text')));
  assert.equal(values.get('settings:model'), 'opus');
  assert.deepEqual(values.get('settings:env'), { EDITOR: 'vim', GITHUB_TOKEN: WITHHELD });
  assert.equal(values.has('settings:enabledPlugins'), false, 'enabledPlugins travels with the plugin items');
  assert.ok(values.has('signin:plain|aa'), 'a sign-in with no refresh token may travel');
  assert.ok(values.has('signin:stable|cc'), 'a server seen to keep its refresh token may travel');
  assert.equal(values.has('signin:rotating|bb'), false, 'a rotating sign-in never travels');
  assert.equal(values.has('signin:emptied|dd'), false, "the CLI's emptied entry is a failed sign-in");
  assert.deepEqual(values.get('claudio:guards'), { rules: [1] });
  const all = JSON.stringify([...values]);
  assert.equal(all.includes('login-access') || all.includes('login-refresh'), false, 'the Claude login is never read into the profile');
  assert.equal(all.includes('ghp_secret') || all.includes('Bearer abc'), false, 'secrets inside definitions are withheld');
});

test('a received profile is applied through the CLI and the files it reads, and each kind reports what it did', async () => {
  const a = fresh('apply', { catalog: { 'fmt@tools': '1.3.0', 'lint@tools': '2.0.0' } });
  const c = a.configDir;
  const market = join(a.root, 'markets', 'tools');
  mkdirSync(market, { recursive: true });
  writeFileSync(join(a.bin, 'node'), '');
  writeJson(join(c, 'settings.json'), { theme: 'dark', model: 'sonnet' });
  writeJson(a.stateFile, { mcpServers: { remote: { type: 'http', url: 'https://old', headers: { Authorization: 'Bearer mine' } } } });
  writeJson(join(c, '.credentials.json'), { claudeAiOauth: { accessToken: 'my-login' } });
  chmodSync(join(c, '.credentials.json'), 0o600);
  const claudio = docs();
  const secrets = docs();
  // The other device's clock may say anything: a time no Date holds does not stop the apply
  const formatter = shared('plugin:fmt@tools', { version: '1.3.0', enabled: true });
  if (formatter.shared) formatter.shared.atMs = 9e15;
  const p = profile(
    [
      shared('file:CLAUDE.md', { text: 'from the other device\n' }),
      shared('file:agents/reviewer.md', { text: 'review\n' }),
      shared('file:skills/deploy', { files: { 'SKILL.md': 'go\n', 'scripts/run.sh': 'echo\n' } }),
      shared('settings:model', 'opus'),
      shared('settings:env', { EDITOR: 'vim' }),
      shared('mcp:remote', { type: 'http', url: 'https://new', headers: { Authorization: WITHHELD } }),
      shared('mcp:local', { command: 'node', args: ['s.js'] }),
      shared('marketplace:tools', { source: market }),
      formatter,
      shared('plugin:lint@tools', { version: '2.0.0', enabled: false }),
      shared('claudio:guards', { rules: [2] }),
      shared('secret:youtrack', { token: 'yt' }),
      shared('signin:plain|aa', { serverName: 'plain', accessToken: 'copied', expiresAt: 5 }),
    ],
    { secrets: { 'secret:youtrack': true, 'signin:plain|aa': true } },
  );
  const report = await applyProfile(p, opts(a, { claudio, secrets }));
  const failed = report.results.filter((r) => r.outcome !== 'applied' && r.item !== 'plugin:lint@tools');
  assert.deepEqual(failed, [], JSON.stringify(failed));
  assert.equal(outcome(report.results, 'plugin:lint@tools')?.outcome, 'unchanged', 'a plugin switched off elsewhere is not installed here');

  assert.equal(readFileSync(join(c, 'CLAUDE.md'), 'utf8'), 'from the other device\n');
  assert.equal(readFileSync(join(c, 'agents', 'reviewer.md'), 'utf8'), 'review\n');
  assert.equal(readFileSync(join(c, 'skills', 'deploy', 'scripts', 'run.sh'), 'utf8'), 'echo\n');
  const settings = readJson(join(c, 'settings.json'));
  assert.equal(settings.theme, 'dark', 'every other key stays');
  assert.equal(settings.model, 'opus');
  assert.deepEqual(settings.enabledPlugins, { 'fmt@tools': true });
  const servers = readJson(a.stateFile).mcpServers as Record<string, Record<string, unknown>>;
  assert.deepEqual(servers.remote, { type: 'http', url: 'https://new', headers: { Authorization: 'Bearer mine' } }, "the withheld header takes this device's own value");
  assert.deepEqual(servers.local, { command: 'node', args: ['s.js'] });
  assert.ok(a.calls.some((x) => x.join(' ') === `plugin marketplace add ${market}`));
  assert.ok(a.calls.some((x) => x.join(' ') === 'plugin install fmt@tools --scope user'));
  assert.equal(
    a.calls.some((x) => x.includes('-y')),
    false,
    'never -y',
  );
  assert.deepEqual(claudio.store.guards, { rules: [2] });
  assert.deepEqual(secrets.store.youtrack, { token: 'yt' });
  const creds = readFileSync(join(c, '.credentials.json'), 'utf8');
  assert.ok(creds.includes('"my-login"'), 'the login is left as it was');
  assert.equal((JSON.parse(creds) as { mcpOAuth: Record<string, { accessToken: string }> }).mcpOAuth['plain|aa']?.accessToken, 'copied');
  assert.equal(statSync(join(c, '.credentials.json')).mode & 0o777, 0o600);

  // Applied twice, nothing more is run or written
  const before = a.calls.length;
  const again = await applyProfile(p, opts(a, { claudio, secrets }));
  assert.deepEqual(
    again.results.filter((r) => r.outcome !== 'unchanged').map((r) => r.item),
    [],
  );
  assert.equal(a.calls.length, before);
});

test('switches decide what a device takes: a kind switched off, and secrets off until turned on one by one', async () => {
  const a = fresh('switches');
  const secrets = docs();
  const p = profile([shared('file:CLAUDE.md', { text: 'x' }), shared('secret:youtrack', { token: 'yt' }), shared('signin:plain|aa', { serverName: 'plain', accessToken: 't' })], { userFiles: false });
  const report = await applyProfile(p, opts(a, { secrets }));
  assert.equal(outcome(report.results, 'file:CLAUDE.md')?.outcome, 'switched-off');
  assert.equal(outcome(report.results, 'secret:youtrack')?.outcome, 'switched-off');
  assert.equal(outcome(report.results, 'signin:plain|aa')?.outcome, 'switched-off');
  assert.equal(existsSync(join(a.configDir, 'CLAUDE.md')), false);
  assert.equal(existsSync(join(a.configDir, '.credentials.json')), false);
  assert.deepEqual(secrets.store, {});
});

test('a guard waits for the person to confirm its value here, and a hook whose script is missing is left out', async () => {
  const a = fresh('guards');
  const script = join(a.home, 'hooks', 'ok.sh');
  mkdirSync(join(a.home, 'hooks'), { recursive: true });
  writeFileSync(script, '#!/bin/sh\n');
  const hooks = {
    PreToolUse: [
      { matcher: 'Bash', hooks: [{ type: 'command', command: `${script} --check` }] },
      { matcher: 'Edit', hooks: [{ type: 'command', command: '~/hooks/missing.sh' }] },
    ],
  };
  const items = [shared('settings:permissions', { allow: ['Bash(*)'] }, { op: 'perm-1' }), shared('settings:hooks', hooks, { op: 'hooks-1' })];
  const first = await applyProfile(profile(items), opts(a));
  assert.equal(outcome(first.results, 'settings:permissions')?.outcome, 'needs-confirmation');
  assert.equal(outcome(first.results, 'settings:hooks')?.outcome, 'needs-confirmation');
  assert.equal(existsSync(join(a.configDir, 'settings.json')), false, 'nothing is written before the confirmation');

  // A confirmation of another value does not count
  const stale = await applyProfile(profile(items, { confirmed: { 'settings:permissions': 'perm-0' } }), opts(a));
  assert.equal(outcome(stale.results, 'settings:permissions')?.outcome, 'needs-confirmation');

  const confirmed = await applyProfile(profile(items, { confirmed: { 'settings:permissions': 'perm-1', 'settings:hooks': 'hooks-1' } }), opts(a));
  assert.equal(outcome(confirmed.results, 'settings:permissions')?.outcome, 'applied');
  const hookResult = outcome(confirmed.results, 'settings:hooks');
  assert.equal(hookResult?.outcome, 'hook-missing');
  assert.ok(hookResult?.detail?.includes(join(a.home, 'hooks', 'missing.sh')), hookResult?.detail ?? 'no detail');
  const settings = readJson(join(a.configDir, 'settings.json'));
  assert.deepEqual(settings.permissions, { allow: ['Bash(*)'] });
  assert.deepEqual(settings.hooks, { PreToolUse: [hooks.PreToolUse[0]] }, 'the hook whose script is here is kept, the other one is not run');
  assert.equal(confirmed.echoes.length, 0, 'a hook left out here is no change for the other devices');
});

test('a stdio server whose command is not here is not installed, and a secret this device lacks is asked for', async () => {
  const a = fresh('servers');
  const report = await applyProfile(
    profile([
      shared('mcp:abs', { command: '/opt/nowhere/server', args: [] }),
      shared('mcp:bare', { command: 'not-on-path' }),
      shared('mcp:remote', { type: 'http', url: 'https://x', headers: { Authorization: WITHHELD } }),
      shared('settings:env', { TOKEN: WITHHELD }),
    ]),
    opts(a),
  );
  assert.equal(outcome(report.results, 'mcp:abs')?.outcome, 'not-installed');
  assert.match(outcome(report.results, 'mcp:abs')?.detail ?? '', /\/opt\/nowhere\/server/);
  assert.equal(outcome(report.results, 'mcp:bare')?.outcome, 'not-installed');
  assert.equal(outcome(report.results, 'mcp:remote')?.outcome, 'needs-secret');
  assert.equal(outcome(report.results, 'settings:env')?.outcome, 'needs-secret');
  assert.equal(a.calls.length, 0, 'no command ran');
});

test('a received file item never writes outside the user files the CLI reads', async () => {
  const a = fresh('traversal');
  const names = ['../escape.md', '/etc/evil', 'rules/../../escape.md', 'projects/x.jsonl', 'settings.json', 'rules', 'CLAUDE.md/x', 'skills/a/b', 'rules/a\\b.md', 'rules/a\0.md'];
  const report = await applyProfile(
    profile([...names.map((n) => shared(`file:${n}`, { text: 'pwned' })), shared('file:skills/ok', { files: { '../../escape.md': 'pwned' } })]),
    opts(a),
  );
  for (const n of names) assert.equal(outcome(report.results, `file:${n}`)?.outcome, 'refused', n);
  assert.equal(outcome(report.results, 'file:skills/ok')?.outcome, 'refused');
  assert.equal(existsSync(join(a.root, 'escape.md')), false);
  assert.equal(existsSync(join(a.configDir, 'escape.md')), false);
  assert.equal(existsSync(join(a.configDir, 'settings.json')), false);
});

test('the canary stops each kind of write it does not vouch for, and says which check', async () => {
  const items = () => [
    shared('file:CLAUDE.md', { text: 'x' }),
    shared('settings:model', 'opus'),
    shared('mcp:remote', { type: 'http', url: 'https://x' }),
    shared('plugin:fmt@tools', { version: '1', enabled: true }),
    shared('signin:plain|aa', { serverName: 'plain', accessToken: 't' }),
    shared('claudio:guards', { rules: [] }),
  ];
  const sw = { secrets: { 'signin:plain|aa': true } };

  const a = fresh('canary-none');
  const claudio = docs();
  const none = await applyProfile(profile(items(), sw), opts(a, { canary: () => null, claudio }));
  for (const item of ['file:CLAUDE.md', 'settings:model', 'mcp:remote', 'plugin:fmt@tools', 'signin:plain|aa']) assert.equal(outcome(none.results, item)?.outcome, 'canary-pending', item);
  assert.equal(outcome(none.results, 'claudio:guards')?.outcome, 'applied', "Claudio's own documents need no canary");
  assert.equal(a.calls.length, 0);

  const b = fresh('canary-s2');
  const s2 = await applyProfile(profile(items(), sw), opts(b, { canary: () => canary({ s2: 'fail' }), claudio: docs() }));
  for (const item of ['file:CLAUDE.md', 'settings:model', 'plugin:fmt@tools']) {
    assert.equal(outcome(s2.results, item)?.outcome, 'canary-failed', item);
    assert.match(outcome(s2.results, item)?.detail ?? '', /s2/);
  }
  assert.equal(outcome(s2.results, 'mcp:remote')?.outcome, 'applied');
  assert.equal(outcome(s2.results, 'signin:plain|aa')?.outcome, 'applied');

  const c = fresh('canary-s6');
  const s6 = await applyProfile(profile(items(), sw), opts(c, { canary: () => canary({ s6: 'fail', s3c: 'needs-sign-in' }), claudio: docs() }));
  assert.equal(outcome(s6.results, 'signin:plain|aa')?.outcome, 'canary-failed');
  assert.equal(outcome(s6.results, 'mcp:remote')?.outcome, 'canary-pending');
  assert.equal(outcome(s6.results, 'file:CLAUDE.md')?.outcome, 'applied');
});

test('a sign-in is copied only over nothing, an emptied entry or an older one', async () => {
  const a = fresh('signins');
  writeJson(join(a.configDir, '.credentials.json'), {
    claudeAiOauth: { accessToken: 'login' },
    mcpOAuth: { 'newer|a': { serverName: 'newer', accessToken: 'mine', expiresAt: 100 }, 'older|b': { serverName: 'older', accessToken: 'mine', expiresAt: 1 } },
  });
  const report = await applyProfile(
    profile([shared('signin:newer|a', { serverName: 'newer', accessToken: 'theirs', expiresAt: 50 }), shared('signin:older|b', { serverName: 'older', accessToken: 'theirs', expiresAt: 50 })], {
      secrets: { 'signin:newer|a': true, 'signin:older|b': true },
    }),
    opts(a),
  );
  assert.equal(outcome(report.results, 'signin:newer|a')?.outcome, 'unchanged');
  assert.equal(outcome(report.results, 'signin:older|b')?.outcome, 'applied');
  const doc = readJson(join(a.configDir, '.credentials.json')) as { mcpOAuth: Record<string, { accessToken: string }>; claudeAiOauth: unknown };
  assert.equal(doc.mcpOAuth['newer|a']?.accessToken, 'mine');
  assert.equal(doc.mcpOAuth['older|b']?.accessToken, 'theirs');
  assert.deepEqual(doc.claudeAiOauth, { accessToken: 'login' });
});

test('an item removed elsewhere is removed here through the same commands', async () => {
  const a = fresh('removed', { catalog: {} });
  writeFileSync(join(a.configDir, 'CLAUDE.md'), 'old');
  writeJson(a.stateFile, { mcpServers: { gone: { type: 'http', url: 'https://x' } } });
  writeJson(join(a.configDir, 'settings.json'), { model: 'opus', theme: 'dark' });
  writeJson(join(a.configDir, 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'old@tools': [{ scope: 'user', version: '1' }] } });
  const report = await applyProfile(profile([shared('file:CLAUDE.md', null), shared('mcp:gone', null), shared('settings:model', null), shared('plugin:old@tools', null)]), opts(a));
  assert.deepEqual(
    report.results.map((r) => [r.item, r.outcome]),
    [
      ['file:CLAUDE.md', 'applied'],
      ['mcp:gone', 'applied'],
      ['settings:model', 'applied'],
      ['plugin:old@tools', 'applied'],
    ],
  );
  assert.equal(existsSync(join(a.configDir, 'CLAUDE.md')), false);
  assert.deepEqual(readJson(a.stateFile).mcpServers, {});
  assert.deepEqual(readJson(join(a.configDir, 'settings.json')), { theme: 'dark', enabledPlugins: {} });
  assert.ok(a.calls.some((x) => x.join(' ') === 'plugin uninstall old@tools --scope user'));
});
