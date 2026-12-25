import { createHmac } from 'node:crypto';
import { hostname } from 'node:os';
import { errorMessage, type EnrolTakes, type MeshDeviceKind } from '@claudio/shared';
import type { SecretVault } from '../secret-vault.ts';
import type { MeshRpcClient } from './client.ts';
import {
  MeshError,
  type MeshCapacityReading,
  type MeshDeviceList,
  type MeshEnrolRequest,
  type MeshEvent,
  type MeshIdentityStatus,
  type MeshKeys,
  type MeshMethod,
  type MeshMethods,
  type MeshPresence,
  type MeshProfile,
  type MeshProfileSwitches,
  type MeshProfileSwitchesPatch,
  type MeshProfileWrite,
  type MeshProfileWriteResult,
  type MeshSignatureRequest,
} from './protocol.ts';
import { MeshSupervisor, type MeshDeath, type MeshSupervisorOptions, type MeshUnavailable, type MeshUnavailableReason } from './supervisor.ts';

/*
 * What the rest of the core sees of the mesh (plan §7.1): the person's identity, their devices,
 * enrolment and presence, over a daemon the service supervises. The vault keeps the device and
 * profile keys and the wrap key of the person key (sealed: an install whose vault writes plain
 * values gets no mesh). The daemon keeps the person key sealed in its data directory and opens it
 * only to sign what the person confirmed here: a signing request waits (`signing.pending`) until
 * `approveSignature` sends the wrap key with a proof made with the capability this process handed
 * the daemon at start (docs/decisions/mesh-person-key-sealed.md). Keys never leave this class.
 */

/** The vault entry of the mesh's keys */
export const MESH_VAULT_TOOL = 'claudio-mesh';

export type MeshAvailability = 'stopped' | 'starting' | 'running' | 'unavailable';

export interface MeshServiceStatus {
  availability: MeshAvailability;
  /** Why the mesh cannot run, while `unavailable` */
  unavailable: { reason: MeshUnavailableReason; message: string } | null;
  /** The daemon's last answer to `identity.status`, while it runs */
  identity: MeshIdentityStatus | null;
  /**
   * The daemon holds this device's state but the vault has no key for it (or one it refused): the
   * device cannot come back as itself, only start over or be recovered
   */
  keysMissing: boolean;
  /** Why the keys could not be handed over, when they were refused */
  loadError: string | null;
}

/** An event for the routes: the daemon's (never `identity.keys`), and the service's own status */
/** The daemon's methods of shared projects */
export type MeshProjectMethod = Extract<MeshMethod, `project.${string}`>;
/** The daemon's methods of the private space between the person's own devices (docs/my-devices-channel.md) */
export type MeshMineMethod = Extract<MeshMethod, `mine.${string}`>;

export type MeshServiceEvent = Exclude<MeshEvent, { event: 'identity.keys' }> | { event: 'status'; params: MeshServiceStatus };

type MeshVault = Pick<SecretVault, 'get' | 'set' | 'sealed'>;

export interface MeshServiceOptions extends Omit<MeshSupervisorOptions, 'listener'> {
  vault: MeshVault;
  /** The name this device gives itself when the vault's keys rebuild a lost state; the host name by default */
  deviceName?: string;
  log?(message: string): void;
  /** The daemon died with nobody asking it to; it is started again on its own */
  died?(death: MeshDeath): void;
}

const IDENTITY_EVENTS: ReadonlySet<string> = new Set(['identity.revoked', 'enrol.completed', 'enrol.failed', 'devices.changed']);

/**
 * How long a call that may wait for the person's confirmation is given: the daemon's own wait
 * (90 s by default) and some margin, so the daemon's refusal (`signature-expired`) arrives first.
 */
export const SIGNING_CALL_TIMEOUT_MS = 120_000;

export class MeshService {
  private readonly supervisor: MeshSupervisor;
  private readonly listeners = new Set<(event: MeshServiceEvent) => void>();
  private current: MeshServiceStatus = { availability: 'stopped', unavailable: null, identity: null, keysMissing: false, loadError: null };
  /** Bumped on every connection, so a slow preparation of an older one does not overwrite a newer one */
  private generation = 0;
  private savingKeys: Promise<void> = Promise.resolve();
  /** `identity.readKeys` proofs are good once: each uses a number larger than the last */
  private readSeq = 0;

  constructor(private readonly opts: MeshServiceOptions) {
    this.supervisor = new MeshSupervisor({
      ...opts,
      listener: {
        connected: (client) => void this.prepare(client),
        disconnected: () => {
          this.generation += 1;
          if (this.current.availability === 'running') this.setStatus({ availability: 'starting', identity: null });
        },
        event: (event) => this.onEvent(event),
        restarting: ({ reason, attempt, delayMs }) => opts.log?.(`mesh: ${reason}; restart ${attempt} in ${delayMs} ms`),
        unavailable: (reason) => this.setStatus({ availability: 'unavailable', unavailable: reason, identity: null }),
        died: (death) => opts.died?.(death),
        log: (message) => opts.log?.(message),
      },
    });
  }

  get status(): MeshServiceStatus {
    return { ...this.current };
  }

  /** Listens to the mesh's events; the returned function stops listening */
  on(listener: (event: MeshServiceEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Starts the daemon; the answer says at once when the mesh cannot run here */
  start(): MeshServiceStatus {
    if (this.current.availability === 'running' || this.current.availability === 'starting') return this.status;
    if (!this.opts.vault.sealed) {
      // The keys would sit in clear in secrets.json: no mesh until the vault has a key
      const unavailable: MeshUnavailable = { reason: 'vault-unsealed', message: 'the vault has no key (CLAUDIO_SECRET_KEY), so the mesh keys would be stored in clear' };
      this.setStatus({ availability: 'unavailable', unavailable, identity: null });
      return this.status;
    }
    const failure = this.supervisor.start();
    if (!failure) this.setStatus({ availability: 'starting', unavailable: null, identity: null });
    return this.status;
  }

  /** Stops the daemon, for the core's shutdown or the mesh switched off */
  async stop(): Promise<void> {
    this.generation += 1;
    await this.supervisor.stop();
    if (this.current.availability !== 'unavailable') this.setStatus({ availability: 'stopped', identity: null });
    await this.savingKeys;
  }

  /** Resolves once the daemon runs and its keys were handed over, or the mesh is unavailable */
  ready(timeoutMs = 30_000): Promise<MeshServiceStatus> {
    const settled = (): boolean => this.current.availability === 'running' || this.current.availability === 'unavailable';
    if (settled()) return Promise.resolve(this.status);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new MeshError('timeout', `the mesh did not come up within ${timeoutMs} ms`));
      }, timeoutMs);
      const off = this.on(() => {
        if (!settled()) return;
        clearTimeout(timer);
        off();
        resolve(this.status);
      });
    });
  }

  /** The daemon's socket: `ForwardClient` and `ForwardServer` (forward.ts) open connections of their own on it */
  get socketPath(): string {
    return this.supervisor.socketPath;
  }

  /** The daemon's pid, for a test that kills it */
  get pid(): number | null {
    return this.supervisor.pid;
  }

  // ---------- Identity ----------

  async identity(): Promise<MeshIdentityStatus> {
    const status = await this.call('identity.status', {});
    this.setStatus({ identity: status });
    return status;
  }

  async createPerson(personName: string, deviceName: string): Promise<MeshIdentityStatus> {
    const status = await this.call('identity.createPerson', { personName, deviceName });
    await this.readKeys();
    this.setStatus({ identity: status, keysMissing: false, loadError: null });
    return status;
  }

  /** The recovery file, a JSON document sealed with the passphrase, for the person to keep; made once the person confirmed it */
  async exportRecoveryFile(passphrase: string): Promise<string> {
    return (await this.signing('identity.exportRecoveryFile', { passphrase })).file;
  }

  async recoverFromFile(file: string, passphrase: string, deviceName: string): Promise<MeshIdentityStatus> {
    const status = await this.call('identity.recoverFromFile', { file, passphrase, deviceName });
    await this.readKeys();
    this.setStatus({ identity: status, keysMissing: false, loadError: null });
    return status;
  }

  // ---------- Signatures with the person key ----------

  /** What waits for the person's confirmation on this device */
  async signatures(): Promise<MeshSignatureRequest[]> {
    return (await this.call('signing.list', {})).requests;
  }

  /**
   * The person confirmed it here: the wrap key the vault keeps goes to the daemon with the
   * capability's proof, and the request is signed. Answers once it was, with the signing's error
   * if it failed.
   */
  async approveSignature(id: string): Promise<void> {
    const wrapKey = this.opts.vault.get(MESH_VAULT_TOOL).personWrapKey;
    if (!wrapKey) throw new MeshError('wrong-wrap-key', 'the vault keeps no key that opens the person key here');
    await this.call('signing.confirm', { id, decision: 'approve', proof: this.proof(`claudio-mesh/confirm\0${id}\0approve`), wrapKey }, { timeoutMs: SIGNING_CALL_TIMEOUT_MS });
  }

  /** The person refused it: the request that waited fails with `signature-denied` */
  async denySignature(id: string): Promise<void> {
    await this.call('signing.confirm', { id, decision: 'deny', proof: this.proof(`claudio-mesh/confirm\0${id}\0deny`) });
  }

  // ---------- Devices and enrolment ----------

  devices(): Promise<MeshDeviceList> {
    return this.call('devices.list', {});
  }

  /** On the new device: dials the device whose QR payload was read; the code it answers is shown to the person */
  async enrolStart(qr: string, deviceName: string): Promise<{ code: string; deviceId: string; target: string }> {
    const started = await this.call('devices.enrolStart', { qr, deviceName });
    await this.readKeys();
    void this.identity().catch(() => undefined);
    return started;
  }

  /** On the approving device, when the person starts "add a device": requests are taken until the answer's `expiresMs` */
  async enrolOpen(ttlMs?: number): Promise<{ expiresMs: number }> {
    return this.call('devices.enrolOpen', ttlMs === undefined ? {} : { ttlMs });
  }

  /** The person left "add a device": no more requests, and those waiting are refused */
  async enrolClose(): Promise<void> {
    await this.call('devices.enrolClose', {});
  }

  async enrolPending(): Promise<MeshEnrolRequest[]> {
    return (await this.call('devices.enrolPending', {})).requests;
  }

  /**
   * On the approving device: signs the certificate of the request from `device` once `code` is the
   * one the new device shows and the person confirmed the signature (`approveSignature`). The UI
   * asks the person to type the code from the new device's screen; the daemon never shows it on
   * this side. A wrong code fails with `wrong-code`, and the third one refuses the request.
   */
  enrolApprove(device: string, code: string, options: { withPersonKey?: boolean; replaces?: string; takes?: EnrolTakes } = {}): Promise<{ device: string; name: string }> {
    return this.signing('devices.enrolApprove', { device, code, ...options });
  }

  async enrolDeny(device: string): Promise<void> {
    await this.call('devices.enrolDeny', { device });
  }

  /** Waits for the person's confirmation, as every signature with the person key does */
  async revoke(device: string, reason?: string): Promise<void> {
    await this.signing('devices.revoke', reason ? { device, reason } : { device });
  }

  /** Waits for the person's confirmation, as every signature with the person key does */
  async rename(device: string, name: string): Promise<void> {
    await this.signing('devices.rename', { device, name });
  }

  // ---------- Presence ----------

  async presence(): Promise<MeshPresence[]> {
    return (await this.call('presence.list', {})).devices;
  }

  /** The round trip to a device; `device-offline` at once when there is no session with it */
  async ping(device: string): Promise<number> {
    return (await this.call('presence.ping', { device })).rttMs;
  }

  /** This device's kind, for the person's other devices' marks */
  async setKind(kind: MeshDeviceKind): Promise<void> {
    await this.call('presence.setKind', { kind });
  }

  /** This device's capacity, for the person's other devices (capacity.ts) */
  async reportCapacity(reading: MeshCapacityReading): Promise<void> {
    await this.call('capacity.report', reading);
  }

  // ---------- The person's profile (plan §7.6, docs/mesh-profile.md) ----------

  /** The profile as it applies on this device, with this device's switches */
  profile(): Promise<MeshProfile> {
    return this.call('profile.read', {});
  }

  /** Signed operations in the person's own log; a write equal to its scope's winner is answered `unchanged` */
  writeProfile(writes: MeshProfileWrite[]): Promise<MeshProfileWriteResult> {
    return this.call('profile.write', { writes });
  }

  profileSwitches(): Promise<MeshProfileSwitches> {
    return this.call('profile.switches', {});
  }

  setProfileSwitches(patch: MeshProfileSwitchesPatch): Promise<MeshProfileSwitches> {
    return this.call('profile.setSwitches', patch);
  }

  /** The person confirmed a guard's value on this device (`op`); null withdraws the confirmation */
  confirmProfile(item: string, op: string | null): Promise<MeshProfileSwitches> {
    return this.call('profile.confirm', { item, op });
  }

  // ---------- Shared projects (docs/mesh-projects.md, docs/mesh-shared-projects.md) ----------

  /**
   * One of the daemon's `project.*` methods, for the core's shared projects. What the owner's person
   * key signs (creating a project, an invite, membership and the project's rules) waits for the
   * person's confirmation, so those are given the signing wait.
   */
  project<M extends MeshProjectMethod>(method: M, params: MeshMethods[M]['params']): Promise<MeshMethods[M]['result']> {
    return this.call(method, params, { timeoutMs: SIGNING_CALL_TIMEOUT_MS });
  }

  /** One of the daemon's `mine.*` methods: the private space between the person's own devices */
  mine<M extends MeshMineMethod>(method: M, params: MeshMethods[M]['params']): Promise<MeshMethods[M]['result']> {
    return this.call(method, params);
  }

  // ---------- Inside ----------

  private call<M extends MeshMethod>(method: M, params: MeshMethods[M]['params'], options: { timeoutMs?: number } = {}): Promise<MeshMethods[M]['result']> {
    if (this.current.availability === 'unavailable' || this.current.availability === 'stopped') {
      return Promise.reject(new MeshError('unavailable', this.current.unavailable?.message ?? 'the mesh is not running'));
    }
    return this.supervisor.client.call(method, params, options);
  }

  /** A call that signs with the person key: it answers once the person confirmed it here */
  private signing<M extends MeshMethod>(method: M, params: MeshMethods[M]['params']): Promise<MeshMethods[M]['result']> {
    return this.call(method, params, { timeoutMs: SIGNING_CALL_TIMEOUT_MS });
  }

  /** HMAC-SHA256 of `message` under the capability of the daemon running now, hex */
  private proof(message: string): string {
    const secret = this.supervisor.capability;
    if (!secret) throw new MeshError('unavailable', 'the mesh is not running');
    return createHmac('sha256', secret).update(message).digest('hex');
  }

  /** Reads the keys with the capability and keeps them: after `identity.keys`, and after a call that made some */
  private async readKeys(client: MeshRpcClient = this.supervisor.client): Promise<void> {
    this.readSeq += 1;
    const seq = this.readSeq;
    const keys = await client.call('identity.readKeys', { seq, proof: this.proof(`claudio-mesh/read-keys\0${seq}`) });
    await this.saveKeys(keys);
  }

  /**
   * Every connection: reads the identity and, when the daemon waits for its keys, hands it those
   * the vault keeps. The mesh counts as running only after that, so no call races the load.
   */
  private async prepare(client: MeshRpcClient): Promise<void> {
    const generation = ++this.generation;
    try {
      let identity = await client.call('identity.status', {});
      let keysMissing = false;
      let loadError: string | null = null;
      const kept = this.opts.vault.get(MESH_VAULT_TOOL);
      const deviceKey = kept.deviceKey;
      // `new` with keys kept: the daemon's state file was lost, the vault's keys rebuild it
      if (identity.state === 'locked' || (identity.state === 'new' && deviceKey)) {
        if (!deviceKey) {
          keysMissing = true;
        } else {
          try {
            identity = await client.call('identity.load', {
              deviceKey,
              // A vault of before the sealing keeps the person key itself: the daemon seals it now,
              // and the wrap key it answers replaces it here (saveKeys)
              ...(kept.personKey ? { personKey: kept.personKey } : {}),
              ...(kept.profileKey ? { profileKey: kept.profileKey } : {}),
              deviceName: this.opts.deviceName ?? hostname(),
            });
            await this.readKeys(client);
          } catch (error) {
            loadError = errorMessage(error);
            keysMissing = identity.state === 'locked';
            this.opts.log?.(`mesh: the daemon refused the vault's keys: ${loadError}`);
          }
        }
      }
      if (generation !== this.generation) return;
      this.setStatus({ availability: 'running', unavailable: null, identity, keysMissing, loadError });
    } catch (error) {
      // The connection dropped meanwhile: the next one prepares again
      this.opts.log?.(`mesh: preparing the daemon failed: ${errorMessage(error)}`);
    }
  }

  private onEvent(event: MeshEvent): void {
    if (event.event === 'identity.keys') {
      void this.readKeys().catch((error: unknown) => this.opts.log?.(`mesh: could not keep the keys: ${errorMessage(error)}`));
      return;
    }
    if (IDENTITY_EVENTS.has(event.event) && this.current.availability === 'running') void this.identity().catch(() => undefined);
    this.emit(event);
  }

  /**
   * Keeps what `identity.readKeys` answered. The wrap key comes once, right after it was made, so
   * one already kept stays while the daemon holds the person key. A person key in the clear (a vault
   * of before the sealing) is dropped once a wrap key opens the sealed one, and kept otherwise, so
   * the next start can still seal it.
   */
  private saveKeys(keys: MeshKeys): Promise<void> {
    if (!keys.deviceKey) return this.savingKeys;
    const deviceKey = keys.deviceKey;
    // Compared inside the chain: two reads close together both land here
    const write = this.savingKeys.then(async () => {
      const kept = this.opts.vault.get(MESH_VAULT_TOOL);
      const sameDevice = kept.deviceKey === deviceKey;
      const values: Record<string, string> = { deviceKey };
      const profileKey = keys.profileKey ?? (sameDevice ? kept.profileKey : undefined);
      if (profileKey) values.profileKey = profileKey;
      const wrapKey = keys.personWrapKey ?? (sameDevice && keys.holdsPersonKey ? kept.personWrapKey : undefined);
      if (wrapKey) values.personWrapKey = wrapKey;
      else if (sameDevice && kept.personKey) values.personKey = kept.personKey;
      const fields = ['deviceKey', 'profileKey', 'personWrapKey', 'personKey'] as const;
      if (fields.every((field) => kept[field] === values[field])) return;
      await this.opts.vault.set(MESH_VAULT_TOOL, values, { replace: true });
    });
    this.savingKeys = write.catch(() => undefined);
    return write;
  }

  private setStatus(change: Partial<MeshServiceStatus>): void {
    const next = { ...this.current, ...change };
    if (change.availability && change.availability !== 'unavailable' && !('unavailable' in change)) next.unavailable = null;
    this.current = next;
    this.emit({ event: 'status', params: this.status });
  }

  private emit(event: MeshServiceEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.opts.log?.(`mesh: a listener failed: ${errorMessage(error)}`);
      }
    }
  }
}
