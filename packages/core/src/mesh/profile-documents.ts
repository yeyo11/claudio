import { isRecord, type AccountsSettings, type DecisionSettings, type ToolPresetsOverview } from '@claudio/shared';
import type { SettingPath } from '../config/setting-paths.ts';
import type { SecretVault } from '../secret-vault.ts';
import type { ClaudioDocuments, ProfileSecrets } from './profile-collect.ts';

/*
 * Claudio's own settings and the vault's secrets as items of the person's profile (plan §7.6,
 * docs/mesh-profile.md). Each document is read from and written through the store that already
 * owns it, so a received document is validated, chained and announced exactly as a person's edit in
 * Settings would be; a document the store refuses fails that item with the store's words. Nothing
 * here touches a CLI file, so no canary stands in front of it.
 */

/** The rotation rules of `accounts.json` that name no account: ids differ between devices, so `preferred`, `order` and `credits` stay */
export const ACCOUNT_RULES = ['rotateOnLimit', 'threshold', 'hysteresis', 'cooldownSeconds', 'strategy', 'newAccountConfig'] as const satisfies readonly (keyof AccountsSettings)[];

type AccountRule = (typeof ACCOUNT_RULES)[number];

/** The decision points' marks that are this device's, never the person's: consent is granted per device, the rest is the engine's */
const POINT_LOCAL = new Set(['consent', 'demoted', 'promotion']);

/** What the documents need of Core's stores; `Core` passes the stores themselves */
export interface ClaudioStores {
  accounts: {
    settings(): AccountsSettings;
    storedSettingKeys(): ReadonlySet<keyof AccountsSettings>;
    setSettings(patch: Partial<AccountsSettings>): Promise<unknown>;
    resetSettings(paths: readonly (readonly string[])[]): Promise<unknown>;
  };
  presets: {
    overview(): ToolPresetsOverview;
    upsert(id: string, input: unknown): Promise<unknown>;
    remove(id: string): Promise<void>;
    setDefault(input: unknown): Promise<unknown>;
  };
  /** Whether `tool-presets.json` exists: until the first edit the list is the shipped one, which every device has already */
  presetsStored(): boolean;
  guards: {
    stored(): Record<string, unknown>;
    update(input: unknown): Promise<unknown>;
    resetKeys(paths: readonly SettingPath[]): Promise<unknown>;
  };
  decisions: {
    get(): DecisionSettings;
    stored(): Record<string, unknown> | null;
    /** The engine's save, which judges what a write would make active on this device */
    save(input: unknown): Promise<unknown>;
    resetKeys(paths: readonly SettingPath[]): Promise<unknown>;
  };
}

const sortById = <T extends { id: string }>(list: readonly T[]): T[] => [...list].sort((a, b) => a.id.localeCompare(b.id));

function accountsDocument(stores: ClaudioStores): Record<string, unknown> | null {
  const stored = stores.accounts.storedSettingKeys();
  const settings = stores.accounts.settings();
  const out: Record<string, unknown> = {};
  for (const key of ACCOUNT_RULES) if (stored.has(key)) out[key] = settings[key];
  return Object.keys(out).length ? out : null;
}

function decisionsDocument(stores: ClaudioStores): Record<string, unknown> | null {
  const raw = stores.decisions.stored();
  if (!raw || !Object.keys(raw).some((key) => key !== 'supervisorMigrated')) return null;
  const { jev: _jev, ...settings } = stores.decisions.get();
  const points: Record<string, unknown> = {};
  for (const [id, point] of Object.entries(settings.points)) {
    if (!isRecord(point)) continue;
    points[id] = Object.fromEntries(Object.entries(point).filter(([key]) => !POINT_LOCAL.has(key)));
  }
  return { ...settings, points };
}

async function writeAccounts(stores: ClaudioStores, value: unknown): Promise<void> {
  if (value !== null && !isRecord(value)) throw new Error('the accounts document is an object');
  const incoming = value ?? {};
  const patch: Partial<Record<AccountRule, unknown>> = {};
  for (const key of ACCOUNT_RULES) if (incoming[key] !== undefined) patch[key] = incoming[key];
  // The store checks every value, as `PUT /accounts/settings` does
  if (Object.keys(patch).length) await stores.accounts.setSettings(patch as Partial<AccountsSettings>);
  const stored = stores.accounts.storedSettingKeys();
  const reset = ACCOUNT_RULES.filter((key) => incoming[key] === undefined && stored.has(key));
  if (reset.length) await stores.accounts.resetSettings(reset.map((key) => [key]));
}

async function writePresets(stores: ClaudioStores, value: unknown): Promise<void> {
  // The list cannot be removed from Settings, only edited: a removal (a file deleted by hand elsewhere) leaves this one
  if (value === null) return;
  if (!isRecord(value) || !Array.isArray(value.presets)) throw new Error('the tool presets document carries { presets, defaultPresetId }');
  const incoming: { id: string; body: unknown }[] = [];
  for (const preset of value.presets) {
    if (!isRecord(preset) || typeof preset.id !== 'string') throw new Error('a tool preset without an id');
    incoming.push({ id: preset.id, body: preset });
  }
  const wanted = new Set(incoming.map((p) => p.id));
  // The default first goes away from a preset about to be removed, so no step leaves it naming nothing
  await stores.presets.setDefault({ defaultPresetId: null });
  for (const preset of stores.presets.overview().presets) if (!wanted.has(preset.id)) await stores.presets.remove(preset.id);
  for (const preset of incoming) await stores.presets.upsert(preset.id, preset.body);
  const defaultId = typeof value.defaultPresetId === 'string' && wanted.has(value.defaultPresetId) ? value.defaultPresetId : null;
  if (defaultId !== null) await stores.presets.setDefault({ defaultPresetId: defaultId });
}

async function writeGuards(stores: ClaudioStores, value: unknown): Promise<void> {
  if (value !== null && !isRecord(value)) throw new Error('the guards document is an object');
  const incoming = value ?? {};
  // `update` checks the whole body first, and `rules` merges over the stored ones
  if (Object.keys(incoming).length) await stores.guards.update(incoming);
  const reset = Object.keys(stores.guards.stored()).filter((key) => incoming[key] === undefined);
  if (reset.length) await stores.guards.resetKeys(reset.map((key) => [key]));
}

async function writeDecisions(stores: ClaudioStores, value: unknown): Promise<void> {
  if (value === null) {
    // Back to the defaults, every point's consent kept: it is this device's grant
    const raw = stores.decisions.stored() ?? {};
    const paths: SettingPath[] = Object.keys(raw)
      .filter((key) => key !== 'points' && key !== 'supervisorMigrated')
      .map((key) => [key]);
    if (isRecord(raw.points)) {
      for (const [id, point] of Object.entries(raw.points)) {
        if (isRecord(point)) for (const field of Object.keys(point)) if (!POINT_LOCAL.has(field)) paths.push(['points', id, field]);
      }
    }
    if (paths.length) await stores.decisions.resetKeys(paths);
    return;
  }
  if (!isRecord(value)) throw new Error('the decisions document is an object');
  // The promotion gate of this device judges every point the document makes active here
  await stores.decisions.save(value);
}

/** Claudio's own documents (`CLAUDIO_DOCUMENTS`), each present only once the person stored something in it */
export function claudioDocuments(stores: ClaudioStores): ClaudioDocuments {
  return {
    list() {
      const out: Record<string, unknown> = {};
      const accounts = accountsDocument(stores);
      if (accounts) out.accounts = accounts;
      if (stores.presetsStored()) {
        const { defaultPresetId, presets } = stores.presets.overview();
        out['tool-presets'] = { defaultPresetId, presets: sortById(presets) };
      }
      const guards = stores.guards.stored();
      if (Object.keys(guards).length) out.guards = guards;
      const decisions = decisionsDocument(stores);
      if (decisions) out.decisions = decisions;
      return out;
    },
    async write(name, value) {
      switch (name) {
        case 'accounts':
          return writeAccounts(stores, value);
        case 'tool-presets':
          return writePresets(stores, value);
        case 'guards':
          return writeGuards(stores, value);
        case 'decisions':
          return writeDecisions(stores, value);
        default:
          throw new Error(`no Claudio document named ${name} on this device`);
      }
    },
  };
}

/**
 * The vault's secrets that may travel, by vault entry, and the variables of each (plan §7.6: "API keys
 * and the vault's secrets, opt-in per secret"). Never the mesh's own keys (`claudio-mesh`), the paired
 * servers' tokens, or a Claude login token: `CLAUDE_CODE_OAUTH_TOKEN` is an account login, which stays
 * on its device.
 */
export const TRAVELLING_SECRETS: Readonly<Record<string, readonly string[]>> = {
  'claude-code': ['ANTHROPIC_API_KEY'],
  youtrack: ['YOUTRACK_HOST', 'YOUTRACK_TOKEN'],
};

/** A Claude credential of another kind already kept here: the CLI would pick between the two */
const CLAUDE_LOGIN_TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN';

/**
 * The vault's secrets, one item per entry (`secret:claude-code`, `secret:youtrack`). Listing them sends
 * nothing: the watcher sends a secret only once the person switched it on on this device, and applies
 * a received one only where they switched it on too.
 */
export function profileSecrets(vault: Pick<SecretVault, 'get' | 'set' | 'clear'>): ProfileSecrets {
  return {
    list() {
      const out: Record<string, unknown> = {};
      for (const [tool, names] of Object.entries(TRAVELLING_SECRETS)) {
        const kept = vault.get(tool);
        const values = Object.fromEntries(names.flatMap((name) => (kept[name] ? [[name, kept[name]]] : [])));
        if (Object.keys(values).length) out[tool] = values;
      }
      return out;
    },
    async write(name, value) {
      const names = TRAVELLING_SECRETS[name];
      if (!names) throw new Error(`no vault secret named ${name} travels`);
      if (value === null) return vault.clear(name, names);
      if (!isRecord(value)) throw new Error('a secret carries its variables');
      const values: Record<string, string> = {};
      for (const [key, v] of Object.entries(value)) {
        if (!names.includes(key) || typeof v !== 'string' || v === '') throw new Error(`${name} takes ${names.join(', ')}, as text`);
        values[key] = v;
      }
      if (name === 'claude-code' && vault.get(name)[CLAUDE_LOGIN_TOKEN]) throw new Error('this device signs in to Claude Code with a token of its own');
      const stale = names.filter((n) => values[n] === undefined);
      await vault.set(name, values);
      if (stale.length) await vault.clear(name, stale);
    },
  };
}
