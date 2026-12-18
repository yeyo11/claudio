import { hostname } from 'node:os';
import { errorMessage } from '@claudio/shared';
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
} from './protocol.ts';
import { MeshSupervisor, type MeshSupervisorOptions, type MeshUnavailable, type MeshUnavailableReason } from './supervisor.ts';

/*
 * What the rest of the core sees of the mesh (plan §7.1): the person's identity, their devices,
 * enrolment and presence, over a daemon the service supervises. The daemon never writes a key; the
 * vault keeps them (sealed: an install whose vault writes plain values gets no mesh), they are handed
 * to the daemon at every start with `identity.load`, and they never leave this class: results and
 * events reach callers with the keys taken out.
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

export type MeshServiceEvent = Exclude<MeshEvent, { event: 'identity.keys' }> | { event: 'status'; params: MeshServiceStatus };

type MeshVault = Pick<SecretVault, 'get' | 'set' | 'sealed'>;

export interface MeshServiceOptions extends Omit<MeshSupervisorOptions, 'listener'> {
  vault: MeshVault;
  /** The name this device gives itself when the vault's keys rebuild a lost state; the host name by default */
  deviceName?: string;
  log?(message: string): void;
}

const IDENTITY_EVENTS: ReadonlySet<string> = new Set(['identity.revoked', 'enrol.completed', 'enrol.failed', 'devices.changed']);

export class MeshService {
  private readonly supervisor: MeshSupervisor;
  private readonly listeners = new Set<(event: MeshServiceEvent) => void>();
  private current: MeshServiceStatus = { availability: 'stopped', unavailable: null, identity: null, keysMissing: false, loadError: null };
  /** Bumped on every connection, so a slow preparation of an older one does not overwrite a newer one */
  private generation = 0;
  private savingKeys: Promise<void> = Promise.resolve();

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
    const { keys, ...status } = await this.call('identity.createPerson', { personName, deviceName });
    await this.saveKeys(keys);
    this.setStatus({ identity: status, keysMissing: false, loadError: null });
    return status;
  }

  /** The recovery file, a JSON document sealed with the passphrase, for the person to keep */
  async exportRecoveryFile(passphrase: string): Promise<string> {
    return (await this.call('identity.exportRecoveryFile', { passphrase })).file;
  }

  async recoverFromFile(file: string, passphrase: string, deviceName: string): Promise<MeshIdentityStatus> {
    const { keys, ...status } = await this.call('identity.recoverFromFile', { file, passphrase, deviceName });
    await this.saveKeys(keys);
    this.setStatus({ identity: status, keysMissing: false, loadError: null });
    return status;
  }

  // ---------- Devices and enrolment ----------

  devices(): Promise<MeshDeviceList> {
    return this.call('devices.list', {});
  }

  /** On the new device: dials the device whose QR payload was read; the code it answers is shown to the person */
  async enrolStart(qr: string, deviceName: string): Promise<{ code: string; deviceId: string; target: string }> {
    const { keys, ...started } = await this.call('devices.enrolStart', { qr, deviceName });
    if (keys) await this.saveKeys(keys);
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
   * one the new device shows. The UI asks the person to type it from the new device's screen; the
   * daemon never shows it on this side. A wrong code fails with `wrong-code`, and the third one
   * refuses the request.
   */
  enrolApprove(device: string, code: string, options: { withPersonKey?: boolean; replaces?: string } = {}): Promise<{ device: string; name: string }> {
    return this.call('devices.enrolApprove', { device, code, ...options });
  }

  async enrolDeny(device: string): Promise<void> {
    await this.call('devices.enrolDeny', { device });
  }

  async revoke(device: string, reason?: string): Promise<void> {
    await this.call('devices.revoke', reason ? { device, reason } : { device });
  }

  async rename(device: string, name: string): Promise<void> {
    await this.call('devices.rename', { device, name });
  }

  // ---------- Presence ----------

  async presence(): Promise<MeshPresence[]> {
    return (await this.call('presence.list', {})).devices;
  }

  /** The round trip to a device; `device-offline` at once when there is no session with it */
  async ping(device: string): Promise<number> {
    return (await this.call('presence.ping', { device })).rttMs;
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

  /** One of the daemon's `project.*` methods, for the core's shared projects */
  project<M extends MeshProjectMethod>(method: M, params: MeshMethods[M]['params']): Promise<MeshMethods[M]['result']> {
    return this.call(method, params);
  }

  // ---------- Inside ----------

  private call<M extends MeshMethod>(method: M, params: MeshMethods[M]['params']): Promise<MeshMethods[M]['result']> {
    if (this.current.availability === 'unavailable' || this.current.availability === 'stopped') {
      return Promise.reject(new MeshError('unavailable', this.current.unavailable?.message ?? 'the mesh is not running'));
    }
    return this.supervisor.client.call(method, params);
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
              ...(kept.personKey ? { personKey: kept.personKey } : {}),
              ...(kept.profileKey ? { profileKey: kept.profileKey } : {}),
              deviceName: this.opts.deviceName ?? hostname(),
            });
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
      void this.saveKeys(event.params).catch((error: unknown) => this.opts.log?.(`mesh: could not keep the keys: ${errorMessage(error)}`));
      return;
    }
    if (IDENTITY_EVENTS.has(event.event) && this.current.availability === 'running') void this.identity().catch(() => undefined);
    this.emit(event);
  }

  /** The daemon reports both keys whenever one changes, so its answer replaces the entry whole */
  private saveKeys(keys: MeshKeys): Promise<void> {
    if (!keys.deviceKey) return this.savingKeys;
    const values: Record<string, string> = { deviceKey: keys.deviceKey };
    if (keys.personKey) values.personKey = keys.personKey;
    if (keys.profileKey) values.profileKey = keys.profileKey;
    // Compared inside the chain: the result and the `identity.keys` event of one call both land here
    const write = this.savingKeys.then(async () => {
      const kept = this.opts.vault.get(MESH_VAULT_TOOL);
      if (kept.deviceKey === values.deviceKey && kept.personKey === values.personKey && kept.profileKey === values.profileKey) return;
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
