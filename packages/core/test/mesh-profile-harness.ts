import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CliCanary, CliCanaryCheckId, CliCanaryState } from '@claudio/shared';
import type { ProfileExec } from '../src/mesh/profile-apply.ts';
import type { MeshProfile, MeshProfileItem, MeshProfileSwitches, MeshProfileWrite, MeshProfileWriteResult } from '../src/mesh/protocol.ts';

/*
 * Fakes for the profile's tests (docs/mesh-profile.md): a default account in a temp dir, a `claude`
 * that answers the `mcp` and `plugin` commands the applier runs the way the CLI writes its files, and
 * a daemon that keeps the profile in memory.
 */

export interface Account {
  root: string;
  configDir: string;
  stateFile: string;
  home: string;
  /** Where bare commands are looked for */
  bin: string;
  calls: string[][];
  exec: ProfileExec;
}

export const readJson = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;

export function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

const readOr = (file: string, fallback: Record<string, unknown>): Record<string, unknown> => {
  try {
    return readJson(file);
  } catch {
    return fallback;
  }
};

const asRecord = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export interface FakeCli {
  /** Commands that fail, by their first three arguments joined */
  fail?: string[];
  /** Plugin versions the fake marketplaces offer: `plugin@market` to version */
  catalog?: Record<string, string>;
  /** Whether `mcp add-json` writes `type: "stdio"` into a stdio server that had none, as a CLI could */
  normaliseStdio?: boolean;
}

export function account(tag: string, cli: FakeCli = {}): Account {
  const root = mkdtempSync(join(tmpdir(), `mesh-profile-${tag}-`));
  const configDir = join(root, 'claude');
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  for (const d of [configDir, home, bin]) mkdirSync(d, { recursive: true });
  const stateFile = join(configDir, '.claude.json');
  const calls: string[][] = [];
  const exec: ProfileExec = async (args) => {
    calls.push(args);
    const key = args.slice(0, 3).join(' ');
    if (cli.fail?.includes(key)) return { ok: false, output: `simulated failure of ${key}` };
    if (args[0] === 'mcp' && args[1] === 'add-json') {
      const [name, json] = [args[4] ?? '', args[5] ?? '{}'];
      const state = readOr(stateFile, {});
      const def = JSON.parse(json) as Record<string, unknown>;
      if (cli.normaliseStdio && def.type === undefined && typeof def.command === 'string') def.type = 'stdio';
      state.mcpServers = { ...asRecord(state.mcpServers), [name]: def };
      writeJson(stateFile, state);
      return { ok: true, output: '' };
    }
    if (args[0] === 'mcp' && args[1] === 'remove') {
      const state = readOr(stateFile, {});
      const servers = asRecord(state.mcpServers);
      delete servers[args[4] ?? ''];
      state.mcpServers = servers;
      writeJson(stateFile, state);
      return { ok: true, output: '' };
    }
    if (args[0] === 'plugin') {
      const known = join(configDir, 'plugins', 'known_marketplaces.json');
      const records = join(configDir, 'plugins', 'installed_plugins.json');
      const settingsFile = join(configDir, 'settings.json');
      if (args[1] === 'marketplace' && args[2] === 'add') {
        const source = args[3] ?? '';
        const doc = readOr(known, {});
        doc[source.split("/").pop() ?? source] = { source: { source: 'directory', path: source } };
        writeJson(known, doc);
        return { ok: true, output: '' };
      }
      if (args[1] === 'marketplace') return { ok: true, output: '' };
      const id = args[2] ?? '';
      const doc = readOr(records, { version: 2, plugins: {} });
      const plugins = asRecord(doc.plugins);
      const settings = readOr(settingsFile, {});
      const enabled = asRecord(settings.enabledPlugins);
      if (args[1] === 'install' || args[1] === 'update') {
        const version = cli.catalog?.[id];
        if (!version) return { ok: false, output: `Plugin "${id}" not found` };
        plugins[id] = [{ scope: 'user', version, lastUpdated: new Date().toISOString() }];
        enabled[id] = true;
      } else if (args[1] === 'uninstall') {
        delete plugins[id];
        delete enabled[id];
      }
      doc.plugins = plugins;
      settings.enabledPlugins = enabled;
      writeJson(records, doc);
      writeJson(settingsFile, settings);
      return { ok: true, output: '' };
    }
    return { ok: false, output: `this fake does not answer ${key}` };
  };
  return { root, configDir, stateFile, home, bin, calls, exec };
}

export function canary(states: Partial<Record<CliCanaryCheckId, CliCanaryState>> = {}): CliCanary {
  const ids: CliCanaryCheckId[] = ['s1', 's2', 's3c', 's6'];
  const checks = ids.map((id) => ({ id, state: states[id] ?? 'pass', observed: 'seen' }));
  return { version: '2.1.327', checkedAt: '2026-12-17T00:00:00.000Z', state: checks.some((c) => c.state === 'fail') ? 'fail' : 'pass', checks };
}

export const SWITCHES: MeshProfileSwitches = { plugins: true, mcpServers: true, userFiles: true, settings: true, claudioSettings: true, secrets: {}, confirmed: {} };

let opN = 0;

/** A profile item whose shared winner is `value`, written by device `device` */
export function shared(item: string, value: unknown, opts: { device?: string; on?: boolean; op?: string } = {}): MeshProfileItem {
  const op = opts.op ?? `op${++opN}`;
  const kind = item.slice(0, item.indexOf(':'));
  const removed = value === null;
  return {
    item,
    kind,
    on: opts.on ?? true,
    value,
    source: 'shared',
    shared: { op, device: opts.device ?? 'dev-a', atMs: 1_000 + opN, origin: 'claudio', removed, value, base: null },
    overrides: [],
    conflict: null,
  };
}

/** The daemon, kept in memory: the profile it answers, and every write it took */
export class FakeMesh {
  writes: MeshProfileWrite[][] = [];
  constructor(public current: MeshProfile) {}

  async profile(): Promise<MeshProfile> {
    return structuredClone(this.current);
  }

  async writeProfile(writes: MeshProfileWrite[]): Promise<MeshProfileWriteResult> {
    this.writes.push(writes);
    const written: { item: string; op: string }[] = [];
    for (const w of writes) {
      const op = `w${++opN}`;
      written.push({ item: w.item, op });
      const value = w.remove ? null : (w.value ?? null);
      const others = this.current.items.filter((i) => i.item !== w.item);
      const before = this.current.items.find((i) => i.item === w.item);
      if (w.scope === 'device') {
        const base = before ?? shared(w.item, null);
        const override = { op, device: 'dev-me', atMs: Date.now(), origin: w.origin ?? 'claudio', removed: w.remove === true, value, base: w.base ?? null, forDevice: 'dev-me' };
        this.current.items = [...others, { ...base, value: value ?? base.shared?.value ?? null, source: 'override', overrides: [override] }];
      } else {
        const item = shared(w.item, value, { device: 'dev-me', op });
        this.current.items = [...others, item];
      }
    }
    return { written, unchanged: [], refused: [] };
  }
}
