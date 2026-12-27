import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { isAbsolute, join } from 'node:path';
import {
  errorMessage,
  isRecord,
  type ApproveEnrolRequest,
  type EnrolTakes,
  type CreatePersonRequest,
  type MeshDeviceList,
  type MeshEnrolChange,
  type MeshEnrolRequest,
  type MeshEnrolStarted,
  type MeshEnrolWindow,
  type MeshDeviceKind,
  type MeshIdentity,
  type MeshPresence,
  type MeshProfileView,
  type MeshSignatureRequest,
  type MeshSettings,
  type MeshSettingsView,
  type MeshStatus,
  type MyDevice,
} from '@claudio/shared';
import { writeAtomic } from './config/files.ts';
import type { ClaudioEventInput } from './events.ts';
import { CapacityReporter, ForwardClient, ForwardServer, isGuard, MESH_BIN_ENV, MeshError, MeshService, meshBinary, myDevices, parseItem, ProfileHost, type ForwardInboundHandler, type MeshDeath, type MeshProfileSwitchesPatch, type MeshServiceEvent, type MeshServiceStatus, type ProfileWiring, type RunSlots } from './mesh/index.ts';
import type { SecretVault } from './secret-vault.ts';

/*
 * The core's side of the person and their devices (docs/people.md): it runs the mesh service with
 * the settings of `mesh.json`, turns the daemon's events into the event stream's `mesh.*` events,
 * checks what the routes hand it, and refuses every call while the mesh is not running. Passphrases
 * and recovery files pass through here to the daemon and nowhere else: nothing below logs a
 * request, and the service keeps the keys out of every answer.
 */

/** The settings document in the data directory: how the daemon is run, never a key */
export const MESH_SETTINGS_FILE = 'mesh.json';
/** The daemon's `--data-dir`, under Claudio's data directory */
export const MESH_DATA_DIR = 'mesh';
/** What this device last knew it held of each profile item (hashes only), kept between runs */
export const PROFILE_LEDGER_FILE = 'mesh-profile-ledger.json';

export const DEFAULT_MESH_SETTINGS: MeshSettings = { binPath: null, relay: null, bind: [] };

/**
 * The person's own relay (plan §12 question 6: the owner chose a self-hosted `iroh-relay` gated by
 * a shared token). It becomes the default once its token is kept; without one nothing changes.
 */
export const OWN_RELAY_URL = 'https://relay.josegarrido.dev';
/** The vault entry of the relay's access token: a secret of the daemon's, never a CLI's */
export const MESH_RELAY_VAULT_TOOL = 'claudio-mesh-relay';
const RELAY_TOKEN_KEY = 'token';
/** The daemon's own limit: the token travels in an HTTP header */
const MAX_RELAY_TOKEN = 4096;

const MAX_PATH = 4096;
const MAX_NAME = 64;
/** The daemon's own floor (`MIN_PASSPHRASE_CHARS`): the passphrase is the only lock on the recovery file */
const MIN_PASSPHRASE = 12;
const MAX_PASSPHRASE = 1024;
/** The daemon's own requests are capped at 1 MiB; a recovery file is a few hundred bytes */
const MAX_FILE = 64 * 1024;
const MAX_QR = 4096;
const MAX_BIND = 8;
const MAX_RELAYS = 8;
const DEVICE_ID = /^[0-9a-f]{64}$/;
/** A pending signature's id: 16 random bytes in hex */
const SIGNATURE_ID = /^[0-9a-f]{32}$/;
const CODE = /^\d{6}$/;
const BIND = /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:.]+\]):\d{1,5}$/;
const OP = /^[0-9a-f]{64}$/;
/** The daemon's own bound on an item's name, and a bound on how many switches one request changes */
const MAX_ITEM = 600;
const MAX_SWITCHES = 256;
const KIND_SWITCHES = ['plugins', 'mcpServers', 'userFiles', 'settings', 'claudioSettings'] as const;
/** The longest enrolment window the daemon takes, 10 minutes */
const MAX_ENROL_TTL_MS = 10 * 60_000;
const MIN_ENROL_TTL_MS = 10_000;

/** A request the mesh refuses before the daemon sees it: the API answers 400 with its message */
export class MeshRequestError extends Error {
  readonly statusCode = 400;
  readonly reason = 'mesh-bad-request';
}

function bad(message: string): never {
  throw new MeshRequestError(message);
}

function body(raw: unknown): Record<string, unknown> {
  return isRecord(raw) ? raw : bad('the body must be a JSON object');
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') bad(`${field} must be a string`);
  if (value.length > max) bad(`${field} is longer than ${max} characters`);
  return value;
}

/** A display name: trimmed, one line, not empty */
function name(value: unknown, field: string): string {
  const trimmed = text(value, field, MAX_NAME * 4).trim();
  if (!trimmed) bad(`${field} cannot be empty`);
  if ([...trimmed].length > MAX_NAME) bad(`${field} is longer than ${MAX_NAME} characters`);
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) bad(`${field} must be one line of text`);
  return trimmed;
}

function passphrase(value: unknown): string {
  const given = text(value, 'passphrase', MAX_PASSPHRASE);
  if ([...given].length < MIN_PASSPHRASE) bad(`passphrase must have at least ${MIN_PASSPHRASE} characters`);
  return given;
}

function deviceId(value: unknown, field = 'device'): string {
  const id = text(value, field, 64).toLowerCase();
  if (!DEVICE_ID.test(id)) bad(`${field} must be a device id: 64 hexadecimal characters`);
  return id;
}

function signatureId(value: unknown): string {
  const id = text(value, 'id', 32).toLowerCase();
  if (!SIGNATURE_ID.test(id)) bad('id must be a pending signature id: 32 hexadecimal characters');
  return id;
}

function parseRelay(value: unknown): string | null {
  if (value === null) return null;
  const relay = text(value, 'relay', 2048).trim();
  if (relay === '') return null;
  if (relay === 'n0' || relay === 'off') return relay;
  const urls = relay.split(',').map((url) => url.trim());
  if (urls.length > MAX_RELAYS) bad(`relay names more than ${MAX_RELAYS} relays`);
  for (const url of urls) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return bad(`relay: '${url}' is not a URL`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') bad(`relay: '${url}' is not an http or https URL`);
  }
  return urls.join(',');
}

/** One word of printable ASCII, as the daemon takes it; null forgets the token */
function parseRelayToken(value: unknown): string | null {
  if (value === null) return null;
  const token = text(value, 'relayToken', MAX_RELAY_TOKEN + 64).trim();
  if (token === '') bad('relayToken cannot be empty; send null to forget it');
  if (token.length > MAX_RELAY_TOKEN) bad(`relayToken is longer than ${MAX_RELAY_TOKEN} characters`);
  // Never echoed: the message names the rule, not the value
  if (!/^[\x21-\x7e]+$/.test(token)) bad('relayToken must be one word of printable ASCII');
  return token;
}

function parseBind(value: unknown): string[] {
  if (!Array.isArray(value)) bad('bind must be an array of ip:port addresses');
  if (value.length > MAX_BIND) bad(`bind names more than ${MAX_BIND} addresses`);
  return value.map((entry) => {
    const address = text(entry, 'bind', 64).trim();
    if (!BIND.test(address)) bad(`bind: '${address}' is not an ip:port address`);
    return address;
  });
}

function parseBinPath(value: unknown): string | null {
  if (value === null) return null;
  const path = text(value, 'binPath', MAX_PATH).trim();
  if (path === '') return null;
  if (!isAbsolute(path)) bad('binPath must be an absolute path');
  return path;
}

const TAKES_KEYS = ['plugins', 'mcpServers', 'userFiles', 'settings', 'claudioSettings'] as const satisfies readonly (keyof EnrolTakes)[];

/**
 * `takes` of `POST /devices/enrol/approve`: what the new device takes, the five kinds' switches. A
 * kind left out is taken, as it is on any new device, so the daemon always hands over all five
 */
export function parseTakes(raw: unknown): EnrolTakes {
  if (!isRecord(raw)) bad('takes must be an object of switches');
  const takes: EnrolTakes = { plugins: true, mcpServers: true, userFiles: true, settings: true, claudioSettings: true };
  for (const [key, value] of Object.entries(raw)) {
    if (!(TAKES_KEYS as readonly string[]).includes(key)) bad(`takes: unknown switch '${key}'`);
    if (typeof value !== 'boolean') bad(`takes.${key} must be true or false`);
    takes[key as keyof EnrolTakes] = value;
  }
  return takes;
}

/** `PUT /me/profile/switches`: the kinds' switches, the secrets one by one, and guard confirmations */
export function parseProfileSwitches(raw: unknown): { patch: MeshProfileSwitchesPatch; confirmed: Record<string, string | null> } {
  const request = body(raw);
  const patch: MeshProfileSwitchesPatch = {};
  const confirmed: Record<string, string | null> = {};
  const entries = (value: unknown, field: string): [string, unknown][] => {
    if (!isRecord(value)) bad(`${field} must be an object of item keys`);
    const list = Object.entries(value);
    if (list.length > MAX_SWITCHES) bad(`${field} names more than ${MAX_SWITCHES} items`);
    for (const [item] of list) if (item.length > MAX_ITEM) bad(`${field}: an item key is longer than ${MAX_ITEM} characters`);
    return list;
  };
  for (const [key, value] of Object.entries(request)) {
    const kind = KIND_SWITCHES.find((k) => k === key);
    if (kind) {
      if (typeof value !== 'boolean') bad(`${key} must be true or false`);
      patch[kind] = value;
    } else if (key === 'secrets') {
      const secrets: Record<string, boolean> = {};
      for (const [item, on] of entries(value, 'secrets')) {
        const parsed = parseItem(item);
        if (parsed?.kind !== 'signin' && parsed?.kind !== 'secret') bad(`secrets: ${item} is not a signin: or secret: item`);
        if (typeof on !== 'boolean') bad(`secrets: ${item} must be true or false`);
        secrets[item] = on;
      }
      patch.secrets = secrets;
    } else if (key === 'confirmed') {
      for (const [item, op] of entries(value, 'confirmed')) {
        if (!isGuard(item)) bad(`confirmed: ${item} is not a setting that needs confirming`);
        if (op !== null && (typeof op !== 'string' || !OP.test(op.toLowerCase()))) bad(`confirmed: ${item} takes the version's op (64 hexadecimal characters) or null`);
        confirmed[item] = op === null ? null : op.toLowerCase();
      }
    } else bad(`unknown switch '${key}'`);
  }
  return { patch, confirmed };
}

/** What a stored document is worth: a key a `PUT` would refuse falls back to its default */
function sanitize(raw: unknown): MeshSettings {
  const settings = { ...DEFAULT_MESH_SETTINGS };
  if (!isRecord(raw)) return settings;
  const keep = <K extends keyof MeshSettings>(key: K, parse: (value: unknown) => MeshSettings[K]): void => {
    if (raw[key] === undefined) return;
    try {
      settings[key] = parse(raw[key]);
    } catch {
      // Dropped: the default stands in for it
    }
  };
  keep('binPath', parseBinPath);
  keep('relay', parseRelay);
  keep('bind', parseBind);
  return settings;
}

/** The relays the daemon runs with: the setting, else the person's own once its token is kept, else n0's */
export function effectiveRelay(settings: MeshSettings, hasToken: boolean): string {
  return settings.relay ?? (hasToken ? OWN_RELAY_URL : 'n0');
}

/** Whether the token goes to the daemon: only to relays named by URL, never to n0's or with relays off */
export function sendsRelayToken(settings: MeshSettings, hasToken: boolean): boolean {
  const relay = effectiveRelay(settings, hasToken);
  return hasToken && relay !== 'n0' && relay !== 'off';
}

/**
 * The daemon's flags for these settings, on top of what the supervisor always passes. The token
 * itself is never a flag: the supervisor hands it over in a file (`--relay-token-file`).
 */
export function meshArgs(settings: MeshSettings, hasToken = false): string[] {
  const relay = settings.relay ?? (hasToken ? OWN_RELAY_URL : null);
  return [...settings.bind.flatMap((address) => ['--bind', address]), ...(relay ? ['--relay', relay] : [])];
}

/** The ClaudioEvent a daemon event becomes, or null for one the stream does not carry */
export function meshEventFor(event: MeshServiceEvent): ClaudioEventInput | null {
  const enrol = (change: MeshEnrolChange, title: string): ClaudioEventInput => ({ type: 'mesh.enrol', title, enrol: change });
  switch (event.event) {
    case 'status':
      return { type: 'mesh.status', title: `Mesh ${event.params.availability}`, mesh: event.params };
    case 'devices.changed':
    case 'identity.revoked':
    // Missed events: the lists are read again
    case 'events.lagged':
      return { type: 'mesh.devices', title: 'Devices changed' };
    case 'presence.online':
      return { type: 'mesh.presence', title: `${event.params.name} is online`, device: event.params.device, name: event.params.name, online: true, reason: null };
    case 'presence.offline':
      return { type: 'mesh.presence', title: `${event.params.name} is offline`, device: event.params.device, name: event.params.name, online: false, reason: event.params.reason };
    // The profile host says it as `mesh.profile`, once it knows the profile runs here
    case 'profile.changed':
      return null;
    // The shared projects say it as `mesh.project`, once the rows follow the projection
    case 'project.changed':
      return null;
    // The coordination's own (claims' renewals, sessions with members' devices): nothing a screen shows as such
    case 'project.signal':
    case 'project.peer':
      return null;
    // The private space says it as `mesh.my-devices`, once the core read the ops into its rows
    case 'mine.changed':
    case 'mine.signal':
    case 'mine.held':
      return null;
    case 'enrol.request':
      return enrol({ kind: 'requested', ...event.params }, `${event.params.name} asks to join your devices`);
    case 'enrol.resolved':
      return enrol({ kind: 'resolved', ...event.params }, `${event.params.name}: ${event.params.outcome}`);
    case 'enrol.completed':
      return enrol({ kind: 'completed', ...event.params }, 'This device joined your devices');
    case 'enrol.failed':
      return enrol({ kind: 'failed', ...event.params }, 'Joining your devices failed');
    // What waits for the person's confirmation here, and how it ended
    case 'signing.pending':
      return { type: 'mesh.signature', title: event.params.summary, signature: { kind: 'pending', request: event.params } };
    case 'signing.resolved':
      return {
        type: 'mesh.signature',
        title: `Signature ${event.params.outcome}`,
        signature: { kind: 'resolved', id: event.params.id, signature: event.params.kind, outcome: event.params.outcome },
      };
    // A device the daemon would not admit: the log's, not a person's
    case 'presence.refused':
      return null;
  }
}

export interface MeshHostOptions {
  /** Claudio's data directory: `mesh.json` and the daemon's `mesh/` live there */
  dataDir: string;
  vault: Pick<SecretVault, 'get' | 'set' | 'clear' | 'sealed'>;
  emit(event: ClaudioEventInput): void;
  /** Where `CLAUDIO_MESH_BIN` is read; the process's environment by default */
  env?: NodeJS.ProcessEnv;
  /** The name a device gives itself when the vault's keys rebuild a lost state; the host name by default */
  deviceName?: string;
  /** What applying the person's profile needs of the core; without it the profile does not run here */
  profile?: ProfileWiring;
  /** How long the default account's files stay quiet before a pass; 1 s by default */
  profileDebounceMs?: number;
  /**
   * The core's run slots: with them, this device reports its capacity to the daemon while it runs
   * enrolled, for the person's other devices (docs/mesh-placement.md)
   */
  runSlots?: () => RunSlots;
  /**
   * What kind of machine this is (`detectDeviceKind`): said to the daemon while it runs enrolled, so
   * the person's other devices draw its mark. Without it the device does not say, and others draw the generic one
   */
  deviceKind?: MeshDeviceKind;
  /**
   * The core's database: the revoked devices the person deleted here (`mesh_forgotten_devices`).
   * Without it a deleted device is kept in memory only, for a test.
   */
  db?: DatabaseSync;
  log?(message: string): void;
  /** The daemon died with nobody asking it to; it is started again on its own */
  died?(death: MeshDeath): void;
}

export class MeshHost {
  private service: MeshService;
  private off: () => void = () => undefined;
  private current: MeshSettings;
  private started = false;
  private lastStatus = '';
  /** Settings changes, one at a time: each stops the daemon the previous one started */
  private changing: Promise<unknown> = Promise.resolve();
  /** The person's profile on this device (docs/mesh-profile.md); null when the core supplied no wiring */
  private readonly profile: ProfileHost | null;
  /** The core's other users of the daemon's events: the shared projects (shared-projects.ts) */
  private readonly listeners = new Set<(event: MeshServiceEvent) => void>();
  /** What serves the person's other devices here (docs/mesh-devices.md): the routes hand it in */
  private forwardHandler: ForwardInboundHandler | null = null;
  /** Serving forwarded requests, on the daemon that runs now */
  private forwardServer: ForwardServer | null = null;
  /** Reporting this device's capacity, on the daemon that runs now */
  private capacity: CapacityReporter | null = null;
  /** Whether this device's kind was said to the daemon that runs now; said again after a restart of it */
  private kindSaid = false;

  constructor(private readonly opts: MeshHostOptions) {
    this.current = this.read();
    this.profile = opts.profile
      ? new ProfileHost({
          wiring: opts.profile,
          ledgerFile: join(opts.dataDir, PROFILE_LEDGER_FILE),
          emit: opts.emit,
          ...(opts.profileDebounceMs !== undefined ? { debounceMs: opts.profileDebounceMs } : {}),
          ...(opts.log ? { log: opts.log } : {}),
        })
      : null;
    this.service = this.build();
  }

  /** `GET /me` without asking the daemon: what the service last knew */
  get status(): MeshStatus {
    return this.service.status;
  }

  /** The service, for a test that waits on it */
  get mesh(): MeshService {
    return this.service;
  }

  /** `GET /me`: the status, with the identity read again while the daemon runs */
  async me(): Promise<MeshStatus> {
    if (this.service.status.availability === 'running') {
      // A daemon gone meanwhile still leaves the status, which says so
      await this.service.identity().catch(() => undefined);
    }
    return this.service.status;
  }

  start(): MeshStatus {
    this.started = true;
    try {
      return this.service.start();
    } catch (error) {
      // A data directory that cannot be made: the mesh does not run, and nothing else notices
      this.opts.log?.(`mesh: could not start: ${errorMessage(error)}`);
      return this.service.status;
    }
  }

  async stop(): Promise<void> {
    this.started = false;
    await this.changing.catch(() => undefined);
    // The watcher first, so nothing is sent to a daemon on its way out
    await this.profile?.detach();
    this.syncForwarding(null);
    this.syncCapacity(null);
    await this.service.stop();
  }

  /** Reports this device's capacity now, after a run started or ended; nothing while it does not report */
  reportCapacityNow(): void {
    void this.capacity?.reportNow();
  }

  // ---------- My devices (docs/mesh-devices.md) ----------

  /**
   * Serves the person's other devices with `handler` while the daemon runs, again after each
   * restart of the daemon, and stops with null. The API hands in a handler that mounts each request
   * into its own routes as the actor `device:<id>`.
   */
  serveForwarded(handler: ForwardInboundHandler | null): void {
    this.forwardHandler = handler;
    this.syncForwarding(this.service.status);
  }

  /** Whether this core serves forwarded requests on the daemon up now */
  get servingForwarded(): boolean {
    return this.forwardServer?.serving === true;
  }

  /** The entry side of forwarding, on the daemon that runs now; `unavailable` otherwise */
  forwardClient(): ForwardClient {
    const service = this.enrolled();
    return new ForwardClient({ socketPath: service.socketPath });
  }

  /** `GET /me/devices`: this device and the person's others, each with its presence, range and whether it serves */
  async myDevices(): Promise<MyDevice[]> {
    const service = this.enrolled();
    const presence = await service.presence();
    return myDevices(service.status.identity, presence, this.servingForwarded, this.opts.deviceKind ?? null);
  }

  // ---------- Settings ----------

  settingsView(): MeshSettingsView {
    const env = this.opts.env ?? process.env;
    const { binPath } = this.current;
    let binary: MeshSettingsView['binary'] = null;
    if (binPath) {
      if (meshBinary(binPath, {})) binary = { path: binPath, source: 'setting' };
    } else {
      const fromEnv = meshBinary(null, env);
      if (fromEnv) binary = { path: fromEnv, source: 'env' };
    }
    const relayToken = this.relayToken() !== null;
    return { settings: { ...this.current, bind: [...this.current.bind] }, binary, relayToken, effectiveRelay: effectiveRelay(this.current, relayToken), ownRelay: OWN_RELAY_URL };
  }

  /** The relay's access token the vault keeps; it leaves the core only for the daemon */
  private relayToken(): string | null {
    return this.opts.vault.get(MESH_RELAY_VAULT_TOOL)[RELAY_TOKEN_KEY] ?? null;
  }

  /** Changes what is sent, writes `mesh.json`, and runs the daemon again with it when it was started */
  async updateSettings(raw: unknown): Promise<MeshSettingsView> {
    const change = body(raw);
    const next: MeshSettings = { ...this.current };
    let token: string | null | undefined;
    for (const key of Object.keys(change)) {
      if (key === 'relayToken') token = parseRelayToken(change[key]);
      else if (key === 'binPath') next.binPath = parseBinPath(change[key]);
      else if (key === 'relay') next.relay = parseRelay(change[key]);
      else if (key === 'bind') next.bind = parseBind(change[key]);
      else bad(`unknown setting '${key}'`);
    }
    // A vault that would keep the token in clear refuses it, as it refuses the mesh's keys
    if (typeof token === 'string' && !this.opts.vault.sealed) bad('the vault has no key (CLAUDIO_SECRET_KEY), so the relay token would be stored in clear');
    const run = this.changing.then(async () => {
      // The token goes to the vault, never to mesh.json
      if (token === null) await this.opts.vault.clear(MESH_RELAY_VAULT_TOOL);
      else if (token !== undefined) await this.opts.vault.set(MESH_RELAY_VAULT_TOOL, { [RELAY_TOKEN_KEY]: token }, { replace: true });
      await writeAtomic(join(this.opts.dataDir, MESH_SETTINGS_FILE), `${JSON.stringify(next, null, 2)}\n`);
      this.current = next;
      const wasStarted = this.started;
      await this.profile?.detach();
      this.syncForwarding(null);
      this.syncCapacity(null);
      await this.service.stop();
      this.off();
      this.service = this.build();
      if (wasStarted) this.start();
      else this.publish(this.service.status);
      return this.settingsView();
    });
    this.changing = run.catch(() => undefined);
    return run;
  }

  // ---------- The person ----------

  async createPerson(raw: unknown): Promise<MeshIdentity> {
    const service = this.running();
    const request = body(raw);
    const person: CreatePersonRequest = { personName: name(request.personName, 'personName'), deviceName: name(request.deviceName, 'deviceName') };
    return service.createPerson(person.personName, person.deviceName);
  }

  async exportRecoveryFile(raw: unknown): Promise<string> {
    const service = this.running();
    return service.exportRecoveryFile(passphrase(body(raw).passphrase));
  }

  async recover(raw: unknown): Promise<MeshIdentity> {
    const service = this.running();
    const request = body(raw);
    const file = text(request.file, 'file', MAX_FILE);
    if (!file.trim()) bad('file cannot be empty');
    // Checked by the daemon against the file, so any length it was sealed with is taken here
    const secret = text(request.passphrase, 'passphrase', MAX_PASSPHRASE);
    if (!secret) bad('passphrase cannot be empty');
    return service.recoverFromFile(file, secret, name(request.deviceName, 'deviceName'));
  }

  // ---------- Signatures with the person key ----------

  /** What waits for the person's confirmation on this device */
  async signatures(): Promise<MeshSignatureRequest[]> {
    return this.running().signatures();
  }

  /** The person confirmed it on this device: it is signed, and the request that waited answers */
  async approveSignature(id: string): Promise<void> {
    const checked = signatureId(id);
    return this.running().approveSignature(checked);
  }

  /** The person refused it: nothing is signed, and the request that waited fails */
  async denySignature(id: string): Promise<void> {
    const checked = signatureId(id);
    return this.running().denySignature(checked);
  }

  // ---------- Devices ----------

  async devices(): Promise<MeshDeviceList> {
    return this.withoutForgotten(await this.running().devices());
  }

  async renameDevice(id: string, raw: unknown): Promise<MeshDeviceList> {
    const service = this.running();
    await service.rename(deviceId(id, 'id'), name(body(raw).name, 'name'));
    return this.withoutForgotten(await service.devices());
  }

  async revokeDevice(id: string, reason: unknown): Promise<MeshDeviceList> {
    const service = this.running();
    const why = reason === undefined ? undefined : name(reason, 'reason');
    await service.revoke(deviceId(id, 'id'), why);
    return this.withoutForgotten(await service.devices());
  }

  /**
   * Deletes a revoked device from this device's lists for good. Only a revoked one: a device still
   * enrolled is revoked first, which is the person's signature. The signed revocation stays in the
   * person's chain, so every device keeps refusing it; this only stops showing it here.
   */
  async forgetDevice(id: string): Promise<MeshDeviceList> {
    const service = this.running();
    const device = deviceId(id, 'id');
    const list = await service.devices();
    const found = list.devices.find((d) => d.device === device);
    if (!found || this.forgotten().has(device)) throw new MeshError('no-such-device', 'no such device in your device list');
    if (!found.revoked) throw new MeshError('not-revoked', `${found.name} is not revoked: revoke it before deleting it`);
    if (this.opts.db) this.opts.db.prepare('INSERT OR IGNORE INTO mesh_forgotten_devices (device, forgotten_at) VALUES (?, ?)').run(device, new Date().toISOString());
    else this.forgottenHere.add(device);
    this.opts.emit({ type: 'mesh.devices', title: 'Devices changed' });
    return this.withoutForgotten(list);
  }

  /** Revoked devices deleted here, without a database */
  private readonly forgottenHere = new Set<string>();

  private forgotten(): Set<string> {
    if (!this.opts.db) return this.forgottenHere;
    const rows = this.opts.db.prepare('SELECT device FROM mesh_forgotten_devices').all() as Array<{ device: string }>;
    return new Set(rows.map((row) => row.device));
  }

  /** A list without the revoked devices the person deleted here; one enrolled again comes back under a new id anyway */
  private withoutForgotten(list: MeshDeviceList): MeshDeviceList {
    const gone = this.forgotten();
    if (gone.size === 0) return list;
    return { ...list, devices: list.devices.filter((d) => !(d.revoked && gone.has(d.device))) };
  }

  async enrolOpen(raw: unknown): Promise<MeshEnrolWindow> {
    const service = this.running();
    const request = raw === undefined || raw === null ? {} : body(raw);
    const ttl = request.ttlMs;
    if (ttl === undefined) return service.enrolOpen();
    if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < MIN_ENROL_TTL_MS || ttl > MAX_ENROL_TTL_MS) {
      bad(`ttlMs must be a whole number of milliseconds from ${MIN_ENROL_TTL_MS} to ${MAX_ENROL_TTL_MS}`);
    }
    return service.enrolOpen(ttl);
  }

  async enrolClose(): Promise<void> {
    return this.running().enrolClose();
  }

  async enrolPending(): Promise<MeshEnrolRequest[]> {
    return this.running().enrolPending();
  }

  async enrolApprove(raw: unknown): Promise<{ device: string; name: string }> {
    const service = this.running();
    const request = body(raw);
    const code = text(request.code, 'code', 16).replace(/[\s-]/g, '');
    if (!CODE.test(code)) bad('code must be the six digits the new device shows');
    const withPersonKey = request.withPersonKey;
    if (withPersonKey !== undefined && typeof withPersonKey !== 'boolean') bad('withPersonKey must be true or false');
    const options: Pick<ApproveEnrolRequest, 'withPersonKey' | 'replaces'> & { takes?: EnrolTakes } = {};
    if (withPersonKey !== undefined) options.withPersonKey = withPersonKey;
    if (request.replaces !== undefined) options.replaces = deviceId(request.replaces, 'replaces');
    if (request.takes !== undefined) options.takes = parseTakes(request.takes);
    return service.enrolApprove(deviceId(request.device), code, options);
  }

  async enrolDeny(raw: unknown): Promise<void> {
    const service = this.running();
    return service.enrolDeny(deviceId(body(raw).device));
  }

  async enrolStart(raw: unknown): Promise<MeshEnrolStarted> {
    const service = this.running();
    const request = body(raw);
    const qr = text(request.qr, 'qr', MAX_QR).trim();
    if (!qr) bad('qr cannot be empty');
    return service.enrolStart(qr, name(request.deviceName, 'deviceName'));
  }

  // ---------- Presence ----------

  async presence(): Promise<MeshPresence[]> {
    return this.running().presence();
  }

  // ---------- The person's profile ----------

  /** `GET /me/profile` */
  async profileView(): Promise<MeshProfileView> {
    return this.profileReady().view();
  }

  /** `PUT /me/profile/switches`: changes them, applies, and answers the profile */
  async updateProfileSwitches(raw: unknown): Promise<MeshProfileView> {
    const profile = this.profileReady();
    const { patch, confirmed } = parseProfileSwitches(raw);
    await profile.setSwitches(patch, confirmed);
    return profile.view();
  }

  /** `POST /me/profile/apply`: applies the profile now and answers it, with what was not applied */
  async applyProfile(): Promise<MeshProfileView> {
    const profile = this.profileReady();
    await profile.apply();
    return profile.view();
  }

  // ---------- Shared projects ----------

  /** Every event of the daemon, and the service's status, whichever daemon runs after a settings change */
  onEvent(listener: (event: MeshServiceEvent) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** The running service, for the shared projects; `unavailable` while the mesh does not run */
  projectService(): MeshService {
    return this.running();
  }

  // ---------- Inside ----------

  /** The profile host, once this device is enrolled and holds the profile key; the refusal the person reads otherwise */
  private profileReady(): ProfileHost {
    const service = this.running();
    const identity = service.status.identity;
    if (!this.profile) throw new MeshError('unavailable', 'the profile is not wired on this server');
    if (identity?.state !== 'enrolled') throw new MeshError('not-enrolled', 'this device is not enrolled');
    if (!identity.holdsProfileKey) throw new MeshError('no-profile-key', "this device has not received the person's profile key yet");
    this.syncProfile(service, service.status);
    return this.profile;
  }

  /** Runs the profile while the daemon runs, this device is enrolled and it holds the profile key; stops it otherwise */
  private syncProfile(service: MeshService, status: MeshServiceStatus): void {
    if (!this.profile) return;
    const identity = status.identity;
    if (status.availability === 'running' && identity?.state === 'enrolled' && identity.holdsProfileKey && identity.deviceId) {
      this.profile.attach(service, identity.deviceId);
    } else {
      void this.profile.detach();
    }
  }

  /** `profile.changed`: applied when the profile runs; else the key may just have arrived, so the identity is read again */
  private profileChanged(service: MeshService, items: string[], from: string): void {
    if (!this.profile) return;
    if (this.profile.running) {
      this.profile.received(items, from);
      return;
    }
    const status = service.status;
    if (status.availability === 'running' && status.identity?.state === 'enrolled') void service.identity().catch(() => undefined);
  }

  /** The service, when its daemon runs and this device is enrolled: forwarding is between enrolled devices only */
  private enrolled(): MeshService {
    const service = this.running();
    if (service.status.identity?.state !== 'enrolled') throw new MeshError('not-enrolled', 'this device is not enrolled');
    return service;
  }

  /**
   * Serves forwarded requests while the daemon runs and a handler is set; stops otherwise. A new
   * server per daemon run: the socket may move with the settings, and a restarted daemon forgot
   * this core (the server says `forward.serve` again on each connection anyway).
   */
  private syncForwarding(status: MeshServiceStatus | null): void {
    const wanted = this.forwardHandler !== null && status?.availability === 'running' && this.started;
    if (!wanted) {
      this.forwardServer?.stop();
      this.forwardServer = null;
      return;
    }
    if (this.forwardServer || !this.forwardHandler) return;
    const handler = this.forwardHandler;
    this.forwardServer = new ForwardServer({
      socketPath: this.service.socketPath,
      // Read on each request: a handler handed in later replaces the first
      handler: { http: (request, reply) => (this.forwardHandler ?? handler).http(request, reply), socket: (request, upgrade) => {
        const current = this.forwardHandler ?? handler;
        if (current.socket) return current.socket(request, upgrade);
        upgrade.refuse(404, 'no WebSocket is served here');
      } },
      ...(this.opts.log ? { log: this.opts.log } : {}),
    });
    this.forwardServer.start();
  }

  /** Reports capacity while the daemon runs and this device is enrolled: only admitted sessions carry it */
  private syncCapacity(status: MeshServiceStatus | null): void {
    const runSlots = this.opts.runSlots;
    const wanted = runSlots !== undefined && this.started && status?.availability === 'running' && status.identity?.state === 'enrolled';
    if (!wanted) {
      this.capacity?.stop();
      this.capacity = null;
      return;
    }
    if (this.capacity) return;
    const service = this.service;
    this.capacity = new CapacityReporter({ report: (reading) => service.reportCapacity(reading), runs: runSlots, ...(this.opts.log ? { log: this.opts.log } : {}) });
    this.capacity.start();
  }

  /**
   * Says this device's kind once the daemon runs enrolled, and again each time it comes back: the
   * daemon keeps it in memory only. A daemon of before the method answers that it does not know it,
   * which is logged and left: its devices draw the generic mark.
   */
  private syncKind(service: MeshService, status: MeshServiceStatus): void {
    const kind = this.opts.deviceKind;
    const wanted = kind !== undefined && status.availability === 'running' && status.identity?.state === 'enrolled';
    if (!wanted) {
      this.kindSaid = false;
      return;
    }
    if (this.kindSaid) return;
    this.kindSaid = true;
    service.setKind(kind).catch((error: unknown) => this.opts.log?.(`mesh: this device's kind was not said: ${errorMessage(error)}`));
  }

  /** The service, when its daemon runs and holds its keys; `unavailable` otherwise, and the daemon is not asked */
  private running(): MeshService {
    const status = this.service.status;
    if (status.availability === 'running') return this.service;
    throw new MeshError('unavailable', status.unavailable?.message ?? (status.availability === 'starting' ? 'the mesh is starting' : 'the mesh is not running'));
  }

  private read(): MeshSettings {
    try {
      return sanitize(JSON.parse(readFileSync(join(this.opts.dataDir, MESH_SETTINGS_FILE), 'utf8')));
    } catch {
      return { ...DEFAULT_MESH_SETTINGS };
    }
  }

  private build(): MeshService {
    const env = this.opts.env ?? process.env;
    const service = new MeshService({
      dataDir: join(this.opts.dataDir, MESH_DATA_DIR),
      vault: this.opts.vault,
      binPath: this.current.binPath,
      // Only the variable the binary is looked up in: the supervisor gives the daemon PATH and HOME and drops this one
      env: { [MESH_BIN_ENV]: env[MESH_BIN_ENV] },
      args: meshArgs(this.current, this.relayToken() !== null),
      // Read at each start, so a restart after a crash still has it; only relays named by URL get it
      relayToken: () => {
        const token = this.relayToken();
        return token !== null && sendsRelayToken(this.current, true) ? token : null;
      },
      ...(this.opts.deviceName ? { deviceName: this.opts.deviceName } : {}),
      ...(this.opts.log ? { log: this.opts.log } : {}),
      ...(this.opts.died ? { died: this.opts.died } : {}),
    });
    this.off = service.on((event) => {
      for (const listener of this.listeners) {
        try {
          listener(event);
        } catch (error) {
          this.opts.log?.(`mesh: a listener failed: ${errorMessage(error)}`);
        }
      }
      if (event.event === 'status') {
        this.publish(event.params);
        this.syncProfile(service, event.params);
        this.syncForwarding(event.params);
        this.syncCapacity(event.params);
        this.syncKind(service, event.params);
        return;
      }
      if (event.event === 'profile.changed') this.profileChanged(service, event.params.items, event.params.from);
      const forwarded = meshEventFor(event);
      if (forwarded) this.opts.emit(forwarded);
      else if (event.event === 'presence.refused') this.opts.log?.(`mesh: refused ${event.params.device}: ${event.params.reason}`);
    });
    return service;
  }

  /** `mesh.status`, only when the status changed: re-reading the identity on every `GET /me` must not echo */
  private publish(status: MeshStatus): void {
    const key = JSON.stringify(status);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    const event = meshEventFor({ event: 'status', params: status });
    if (event) this.opts.emit(event);
  }
}
