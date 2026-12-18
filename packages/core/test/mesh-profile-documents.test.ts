import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { Core } from '../src/index.ts';
import { MESH_VAULT_TOOL } from '../src/mesh/index.ts';
import { claudioDocuments, profileSecrets, type ClaudioStores } from '../src/mesh/profile-documents.ts';
import { SecretVault } from '../src/secret-vault.ts';
import { tempConfig } from './helpers.ts';

/*
 * Claudio's own settings and the vault's secrets as profile items (docs/mesh-profile.md, "What
 * travels"): each document is read from and written through the store that owns it on two real
 * cores, so what one device lists, the other takes as its own edit would; a removal puts the
 * defaults back; and a secret is listed only from the vault entries that may travel.
 */

const cores: Core[] = [];
const scratch = mkdtempSync(join(tmpdir(), 'mesh-profile-documents-'));
after(async () => {
  for (const core of cores) await core.shutdown();
  rmSync(scratch, { recursive: true, force: true });
});

async function device(): Promise<{ core: Core; docs: ReturnType<typeof claudioDocuments> }> {
  const config = { ...tempConfig(), claudeBin: '/nonexistent/claude' };
  const core = new Core(config);
  cores.push(core);
  await core.restored;
  const stores: ClaudioStores = {
    accounts: core.accounts,
    presets: core.toolPresets,
    presetsStored: () => existsSync(join(config.dataDir, 'tool-presets.json')),
    guards: core.guards,
    decisions: {
      get: () => core.decisionSettings.get(),
      stored: () => core.decisionSettings.stored(),
      save: (input) => core.decisions.saveSettings(input),
      resetKeys: (paths) => core.decisionSettings.resetKeys(paths),
    },
  };
  return { core, docs: claudioDocuments(stores) };
}

test("each of Claudio's documents written on one device is taken on another through its store, and listed back the same", async () => {
  const a = await device();
  const b = await device();
  const fresh = b.docs.list();
  assert.equal(fresh.accounts, undefined, 'a fresh device lists only what the person stored');
  assert.equal(fresh['tool-presets'], undefined, 'the shipped presets are every device’s already');

  await a.core.accounts.setSettings({ threshold: 80, rotateOnLimit: false, preferred: null });
  await a.core.toolPresets.upsert('docs-only', { name: 'Docs only', allowedTools: ['Read', 'Grep'] });
  await a.core.toolPresets.setDefault({ defaultPresetId: 'docs-only' });
  await a.core.guards.update({ mode: 'observe' });
  const decisions = a.core.decisionSettings.get();
  const { jev: _jev, ...settings } = decisions;
  await a.core.decisions.saveSettings({ ...settings, historyDays: 45 });

  const listed = a.docs.list();
  assert.deepEqual(Object.keys(listed).sort(), ['accounts', 'decisions', 'guards', 'tool-presets']);
  assert.deepEqual(listed.accounts, { rotateOnLimit: false, threshold: 80 }, 'only the rules that name no account, and only those stored');
  assert.equal(JSON.stringify(listed.decisions).includes('"jev"'), false, 'the decision key status stays here');
  assert.equal(JSON.stringify(listed.decisions).includes('"consent"'), false, 'consent is granted per device');

  for (const [name, value] of Object.entries(listed)) await b.docs.write(name, value);
  assert.equal(b.core.accounts.settings().threshold, 80);
  assert.equal(b.core.accounts.settings().rotateOnLimit, false);
  assert.equal(b.core.toolPresets.overview().defaultPresetId, 'docs-only');
  assert.deepEqual(b.core.toolPresets.get('docs-only')?.allowedTools, ['Read', 'Grep']);
  assert.equal(b.core.guards.get().mode, 'observe');
  assert.equal(b.core.decisionSettings.get().historyDays, 45);
  assert.deepEqual(b.docs.list(), listed, 'what B holds now lists as what A sent: nothing to send back');
});

test('a document removed elsewhere puts the defaults back here, and a value the store refuses fails with its words', async () => {
  const b = await device();
  await b.core.accounts.setSettings({ threshold: 70 });
  await b.core.guards.update({ mode: 'observe' });
  await b.docs.write('accounts', null);
  assert.equal(b.core.accounts.settings().threshold, 90, 'the default threshold again');
  assert.equal(b.docs.list().accounts, undefined);
  await b.docs.write('guards', { automated: false });
  assert.equal(b.core.guards.get().mode, 'enforce', 'a key the document no longer holds is reset');

  await assert.rejects(b.docs.write('accounts', { threshold: 400 }), /threshold/);
  await assert.rejects(b.docs.write('tool-presets', { presets: [{ name: 'no id' }] }), /without an id/);
  await assert.rejects(b.docs.write('app-settings', {}), /no Claudio document named app-settings/, 'app-settings stays on each device');
});

test("the vault's secrets: only the entries that may travel are listed, a login token is never one, and a write keeps to its variables", async () => {
  const dataDir = join(scratch, 'vault');
  mkdirSync(dataDir, { recursive: true });
  const vault = new SecretVault({ dataDir, secretKey: randomBytes(32).toString('hex') });
  await vault.set(MESH_VAULT_TOOL, { deviceKey: 'never-travels' });
  await vault.set('claudio-servers', { abc: 'server-token' });
  await vault.set('youtrack', { YOUTRACK_HOST: 'https://yt.example', YOUTRACK_TOKEN: 'perm-1' });
  const secrets = profileSecrets(vault);
  assert.deepEqual(secrets.list(), { youtrack: { YOUTRACK_HOST: 'https://yt.example', YOUTRACK_TOKEN: 'perm-1' } });

  await secrets.write('claude-code', { ANTHROPIC_API_KEY: 'sk-from-a' });
  assert.equal(vault.get('claude-code').ANTHROPIC_API_KEY, 'sk-from-a');
  await secrets.write('youtrack', { YOUTRACK_HOST: 'https://other.example' });
  assert.deepEqual(vault.get('youtrack'), { YOUTRACK_HOST: 'https://other.example' }, 'a variable the received secret no longer has goes');
  await secrets.write('youtrack', null);
  assert.deepEqual(vault.get('youtrack'), {});

  await assert.rejects(secrets.write(MESH_VAULT_TOOL, { deviceKey: 'x' }), /no vault secret named/);
  await assert.rejects(secrets.write('claude-code', { CLAUDE_CODE_OAUTH_TOKEN: 'x' }), /takes ANTHROPIC_API_KEY/);
  await vault.set('claude-code', { CLAUDE_CODE_OAUTH_TOKEN: 'login' }, { replace: true });
  await assert.rejects(secrets.write('claude-code', { ANTHROPIC_API_KEY: 'sk' }), /token of its own/, 'a device signed in with a token keeps it');
  assert.deepEqual(secrets.list(), {}, 'a login token is not listed');
});
