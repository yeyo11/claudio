import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CREDENTIALS_FILE, readPluginState, type PluginState, type Rotation } from '@claudio/accounts';
import { isRecord } from '@claudio/shared';
import { itemKey, PLUGIN_SETTINGS, withholdEnv, withholdServer, type ProfileValues } from './profile-items.ts';

/*
 * What the default account wants, read from the files the CLI writes and the existing reconcilers
 * already read (plan §7.6): the plugin records and settings (`readPluginState`), the user MCP servers
 * of the state file, the user files the CLI reads, `settings.json` per key, Claudio's own documents
 * and, only when the person turned them on, MCP sign-ins and the vault's secrets. Nothing is written.
 *
 * Never read: the Claude account login (`claudeAiOauth`), usage history, transcripts, the CLI's
 * caches and its state file beyond `mcpServers`.
 */

/** The largest item that travels: the daemon refuses more than 1 MiB of JSON per value */
export const MAX_ITEM_BYTES = 1 << 20;

/**
 * Claudio's own JSON documents that travel (plan §7.6, "Claudio's own settings": rotation rules,
 * presets, guards, decision points), supplied by the wiring (`profile-documents.ts`) through the
 * stores that already write them in the data dir:
 * - `accounts`: the rotation rules of `accounts.json` that name no account (`rotateOnLimit`,
 *   `threshold`, `hysteresis`, `cooldownSeconds`, `strategy`, `newAccountConfig`); never a credential;
 * - `tool-presets`: `tool-presets.json`;
 * - `guards`: `guards.json`;
 * - `decisions`: `decisions.json` (decision points; never `decision-credentials.json`, never consent).
 *
 * `app-settings.json` stays on each device: its hosts, concurrency and default permission mode are
 * the machine's, and a permission mode that loosened on one device must not spread to the others.
 */
export const CLAUDIO_DOCUMENTS = ['accounts', 'tool-presets', 'guards', 'decisions'] as const;

/** Claudio's own documents, supplied by the wiring; a null value is a document removed */
export interface ClaudioDocuments {
  list(): Record<string, unknown>;
  write(name: string, value: unknown): Promise<void>;
}

/** The vault's secrets the person may let travel one by one, supplied by the wiring */
export interface ProfileSecrets {
  list(): Record<string, unknown>;
  write(name: string, value: unknown): Promise<void>;
}

export interface ProfileSources {
  /** The default account's config dir */
  configDir: string;
  /** The default account's state file (`.claude.json`: in the config dir with `CLAUDE_CONFIG_DIR`, else in `$HOME`) */
  stateFile: string;
  /** How each MCP server treats its refresh token, as the sign-in reconciler learned it */
  rotation?: Readonly<Record<string, Rotation>>;
  claudio?: ClaudioDocuments;
  secrets?: ProfileSecrets;
}

/** One file or directory item of the user's config that the CLI reads */
const FILE_ITEMS = ['CLAUDE.md', 'keybindings.json'] as const;
const DIR_ITEMS = ['rules', 'agents', 'commands', 'output-styles'] as const;
export const SKILLS_DIR = 'skills';

/** How deep and how many files a directory item is walked: links may loop, and a skill is a handful of files */
const MAX_DEPTH = 8;
const MAX_FILES = 2000;

/** The default account as it is, unwithheld: what collecting reads and what applying compares with */
export interface LocalState {
  plugins: PluginState;
  /** The user servers of the state file; null when the file is not one this can read */
  mcpServers: Record<string, Record<string, unknown>> | null;
  /** `settings.json`; null when it is not a JSON object */
  settings: Record<string, unknown> | null;
  files: Map<string, unknown>;
  /** `mcpOAuth` of the credentials file, by key; never the login */
  signIns: Map<string, Record<string, unknown>>;
  claudio: Record<string, unknown>;
  secrets: Record<string, unknown>;
  /** Items left out, and why (too large, not text) */
  skipped: { item: string; reason: string }[];
}

function readJson(file: string): { ok: true; value: unknown } | { ok: false; absent: boolean } {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    return { ok: false, absent: (error as NodeJS.ErrnoException).code === 'ENOENT' };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, absent: false };
  }
}

/** A text file's content, or why it does not travel */
function readText(file: string): { text: string } | { reason: string } {
  let buf: Buffer;
  try {
    buf = readFileSync(file);
  } catch {
    return { reason: 'unreadable' };
  }
  if (buf.length > MAX_ITEM_BYTES) return { reason: 'too-large' };
  if (buf.includes(0)) return { reason: 'not-text' };
  return { text: buf.toString('utf8') };
}

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Every regular file under `dir`, relative, links followed, bounded */
function walk(dir: string): string[] {
  const out: string[] = [];
  const visit = (rel: string, depth: number): void => {
    if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
    let names: string[];
    try {
      names = readdirSync(join(dir, rel)).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const child = rel ? `${rel}/${name}` : name;
      let st;
      try {
        st = statSync(join(dir, child));
      } catch {
        continue;
      }
      if (st.isDirectory()) visit(child, depth + 1);
      else if (st.isFile()) out.push(child);
      if (out.length >= MAX_FILES) return;
    }
  };
  visit('', 0);
  return out;
}

/** The user files the CLI reads, as items: one per file, and one per skill directory */
export function readUserFiles(configDir: string): { files: Map<string, unknown>; skipped: { item: string; reason: string }[] } {
  const files = new Map<string, unknown>();
  const skipped: { item: string; reason: string }[] = [];
  const takeFile = (rel: string): void => {
    const item = itemKey('file', rel);
    const r = readText(join(configDir, rel));
    if ('text' in r) files.set(item, { text: r.text });
    else if (r.reason !== 'unreadable') skipped.push({ item, reason: r.reason });
  };
  for (const name of FILE_ITEMS) {
    try {
      if (statSync(join(configDir, name)).isFile()) takeFile(name);
    } catch {
      // Not there: nothing to send
    }
  }
  for (const dir of DIR_ITEMS) {
    if (!isDir(join(configDir, dir))) continue;
    for (const rel of walk(join(configDir, dir))) takeFile(`${dir}/${rel}`);
  }
  const skills = join(configDir, SKILLS_DIR);
  if (isDir(skills)) {
    let names: string[] = [];
    try {
      names = readdirSync(skills).sort();
    } catch {
      names = [];
    }
    for (const name of names) {
      const at = join(skills, name);
      if (!isDir(at)) continue;
      const item = itemKey('file', `${SKILLS_DIR}/${name}`);
      const content: Record<string, string> = {};
      let size = 0;
      let reason: string | null = null;
      for (const rel of walk(at)) {
        const r = readText(join(at, rel));
        if (!('text' in r)) {
          reason = r.reason === 'unreadable' ? reason : r.reason;
          continue;
        }
        size += Buffer.byteLength(r.text) + rel.length;
        content[rel] = r.text;
      }
      if (size > MAX_ITEM_BYTES) skipped.push({ item, reason: 'too-large' });
      else {
        // A skill with a binary file travels without it, and says so
        if (reason) skipped.push({ item, reason: `partly ${reason}` });
        files.set(item, { files: content });
      }
    }
  }
  return { files, skipped };
}

/** The default account's `mcpOAuth` entries, by key; the login beside them is never read into anything */
export function readSignIns(configDir: string): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  const read = readJson(join(configDir, CREDENTIALS_FILE));
  if (!read.ok || !isRecord(read.value) || !isRecord(read.value.mcpOAuth)) return out;
  for (const [key, entry] of Object.entries(read.value.mcpOAuth)) if (isRecord(entry)) out.set(key, entry);
  return out;
}

export function readLocal(src: ProfileSources): LocalState {
  const state = readJson(src.stateFile);
  let mcpServers: LocalState['mcpServers'] = {};
  if (state.ok) {
    const doc = state.value;
    if (!isRecord(doc)) mcpServers = null;
    else if (doc.mcpServers !== undefined) {
      if (!isRecord(doc.mcpServers)) mcpServers = null;
      else {
        mcpServers = {};
        for (const [name, def] of Object.entries(doc.mcpServers)) if (isRecord(def)) mcpServers[name] = def;
      }
    }
  } else if (!state.absent) mcpServers = null;
  const settingsRead = readJson(join(src.configDir, 'settings.json'));
  const settings = settingsRead.ok ? (isRecord(settingsRead.value) ? settingsRead.value : null) : settingsRead.absent ? {} : null;
  const { files, skipped } = readUserFiles(src.configDir);
  return {
    plugins: readPluginState(src.configDir),
    mcpServers,
    settings,
    files,
    signIns: readSignIns(src.configDir),
    claudio: src.claudio?.list() ?? {},
    secrets: src.secrets?.list() ?? {},
    skipped,
  };
}

/**
 * Whether a sign-in may travel under the S6 rules: it has an access token (the CLI's emptied entry is
 * a failed sign-in), and no refresh token or one the server was seen to keep. A server that rotates its
 * refresh token signs every device out when two of them refresh one grant (S6).
 */
export function copyableSignIn(key: string, entry: Record<string, unknown>, rotation: Readonly<Record<string, Rotation>>): boolean {
  const nonEmpty = (v: unknown): boolean => typeof v === 'string' && v !== '';
  if (!nonEmpty(entry.accessToken)) return false;
  return !nonEmpty(entry.refreshToken) || rotation[key] === 'stable';
}

/** The profile values of a local state, with every secret inside a definition withheld */
export function valuesOf(local: LocalState, rotation: Readonly<Record<string, Rotation>> = {}): ProfileValues {
  const values: ProfileValues = new Map();
  const { plugins } = local;
  for (const [id, p] of plugins.installed) {
    values.set(itemKey('plugin', id), { version: p.version, enabled: plugins.enabled.get(id) !== false, ...(p.key ? { key: p.key } : {}), ...(p.updated ? { updated: p.updated } : {}) });
  }
  for (const [name, source] of plugins.marketplaces) values.set(itemKey('marketplace', name), { source });
  for (const [name, def] of Object.entries(local.mcpServers ?? {})) values.set(itemKey('mcp', name), withholdServer(def));
  for (const [item, value] of local.files) values.set(item, value);
  for (const [key, value] of Object.entries(local.settings ?? {})) {
    if (PLUGIN_SETTINGS.has(key) || value === undefined) continue;
    values.set(itemKey('settings', key), key === 'env' && isRecord(value) ? withholdEnv(value) : value);
  }
  for (const [name, value] of Object.entries(local.claudio)) if (value !== null && value !== undefined) values.set(itemKey('claudio', name), value);
  for (const [key, entry] of local.signIns) if (copyableSignIn(key, entry, rotation)) values.set(itemKey('signin', key), entry);
  for (const [name, value] of Object.entries(local.secrets)) if (value !== null && value !== undefined) values.set(itemKey('secret', name), value);
  // A value the daemon would refuse is said here, not sent
  for (const [item, value] of values) {
    if (Buffer.byteLength(JSON.stringify(value)) > MAX_ITEM_BYTES) {
      values.delete(item);
      local.skipped.push({ item, reason: 'too-large' });
    }
  }
  return values;
}

/** The default account's desired state: item key to value, and what was left out */
export function collectProfile(src: ProfileSources): { values: ProfileValues; skipped: { item: string; reason: string }[] } {
  const local = readLocal(src);
  const values = valuesOf(local, src.rotation ?? {});
  return { values, skipped: local.skipped };
}
