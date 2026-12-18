import { errorMessage, type MeshProfileBlocked, type MeshProfileItemResult, type MeshProfileItemView, type MeshProfileVersionView, type MeshProfileView } from '@claudio/shared';
import type { ClaudioEventInput } from '../events.ts';
import { canaryGate, ProfileLedger, type ApplyOptions, type ApplyReport, type ApplyResult } from './profile-apply.ts';
import { collectProfile } from './profile-collect.ts';
import { effectiveOp, isGuard, parseItem, PROFILE_KINDS } from './profile-items.ts';
import { ProfileWatcher, type ProfileMesh, type PublishReport } from './profile-watch.ts';
import { MeshError, type MeshDeviceList, type MeshProfileItem, type MeshProfileSwitches, type MeshProfileSwitchesPatch, type MeshProfileVersion } from './protocol.ts';

/*
 * The person's profile wired into the core (plan §7.6, docs/mesh-profile.md): while this device is
 * enrolled and holds the profile key, the default account is watched and every change of it becomes
 * an operation, and the profile is applied when it starts, when another device's operations arrive
 * (`profile.changed`) and when the person asks. What the routes see of it carries no value: items,
 * where they came from and what happened to them here.
 */

/** What the host needs of the mesh: `MeshService` has these */
export interface ProfileHostMesh extends ProfileMesh {
  setProfileSwitches(patch: MeshProfileSwitchesPatch): Promise<MeshProfileSwitches>;
  confirmProfile(item: string, op: string | null): Promise<MeshProfileSwitches>;
  devices(): Promise<MeshDeviceList>;
}

/** What applying needs of the core (the default account, its CLI, the canary, Claudio's documents, the vault), and the documents' files to watch */
export type ProfileWiring = Omit<ApplyOptions, 'deviceId' | 'ledger'> & { alsoWatch?: readonly string[] };

export interface ProfileHostOptions {
  wiring: ProfileWiring;
  /** Where the ledger of what this device last held is kept between runs */
  ledgerFile: string;
  emit(event: ClaudioEventInput): void;
  debounceMs?: number;
  log?(line: string): void;
}

/** Outcomes that are no news: done, nothing to do, or the person's own switch */
const SETTLED: ReadonlySet<ApplyResult['outcome']> = new Set(['applied', 'unchanged', 'switched-off']);

const resultOf = (r: ApplyResult): MeshProfileItemResult => ({ item: r.item, outcome: r.outcome, detail: r.detail ?? null });

export class ProfileHost {
  private attached: { mesh: ProfileHostMesh; deviceId: string; watcher: ProfileWatcher } | null = null;
  private last: { at: string; results: Map<string, ApplyResult> } | null = null;
  private readonly said = new Set<string>();

  constructor(private readonly opts: ProfileHostOptions) {}

  /** Whether the watcher runs: this device is enrolled and holds the profile key */
  get running(): boolean {
    return this.attached !== null;
  }

  /**
   * Starts the watcher for this mesh and device, once, and applies the profile at once: the start of
   * the mesh, or an enrolment that just completed. Calling it again for the same pair does nothing.
   */
  attach(mesh: ProfileHostMesh, deviceId: string): void {
    if (this.attached?.mesh === mesh && this.attached.deviceId === deviceId) return;
    void this.detach();
    const { alsoWatch, ...apply } = this.opts.wiring;
    const watcher = new ProfileWatcher({
      ...apply,
      deviceId,
      mesh,
      ledger: new ProfileLedger(this.opts.ledgerFile),
      ...(alsoWatch ? { alsoWatch } : {}),
      ...(this.opts.debounceMs !== undefined ? { debounceMs: this.opts.debounceMs } : {}),
      published: (report) => this.published(report, deviceId),
      ...(this.opts.log ? { log: this.opts.log } : {}),
    });
    this.attached = { mesh, deviceId, watcher };
    // Queued before the watcher's first pass: a first run lets the profile win over what is here
    void this.apply().catch((error: unknown) => this.sayOnce(`apply:${errorMessage(error)}`, `profile: applying failed: ${errorMessage(error)}`));
    watcher.start();
  }

  /** Stops watching; resolves once a pass under way has ended */
  detach(): Promise<void> {
    const attached = this.attached;
    this.attached = null;
    if (!attached) return Promise.resolve();
    attached.watcher.close();
    return attached.watcher.idle();
  }

  /** Another device's operations changed these items here: said on the stream, then applied */
  received(items: string[], from: string): void {
    if (!this.attached) return;
    this.opts.emit({ type: 'mesh.profile', title: 'Your profile changed on another device', change: 'changed', items: [...items], from, notApplied: 0 });
    void this.apply().catch((error: unknown) => this.sayOnce(`apply:${errorMessage(error)}`, `profile: applying failed: ${errorMessage(error)}`));
  }

  /** Applies the profile to the default account now, and says what it did */
  async apply(): Promise<ApplyReport> {
    const attached = this.need();
    const report = await attached.watcher.apply();
    this.last = { at: new Date().toISOString(), results: new Map(report.results.map((r) => [r.item, r])) };
    for (const r of report.results) {
      // A canary that stops a kind of write is said once per check and version, not once per item
      if (r.outcome === 'canary-failed' || r.outcome === 'canary-pending') this.sayOnce(`canary:${parseItem(r.item)?.kind ?? ''}:${r.detail ?? ''}`, `profile: ${parseItem(r.item)?.kind ?? r.item} not written here: ${r.detail ?? r.outcome}`);
    }
    const written = report.results.filter((r) => r.outcome === 'applied' || r.outcome === 'hook-missing').map((r) => r.item);
    const notApplied = report.results.filter((r) => !SETTLED.has(r.outcome)).length;
    const title = notApplied ? `Your profile was applied here; ${notApplied} not applied` : 'Your profile was applied here';
    this.opts.emit({ type: 'mesh.profile', title, change: 'applied', items: written, from: null, notApplied });
    return report;
  }

  /** Changes this device's switches and confirmations, then applies and sends what they let through */
  async setSwitches(patch: MeshProfileSwitchesPatch, confirmed: Readonly<Record<string, string | null>>): Promise<void> {
    const attached = this.need();
    if (Object.keys(patch).length) await attached.mesh.setProfileSwitches(patch);
    for (const [item, op] of Object.entries(confirmed)) await attached.mesh.confirmProfile(item, op);
    // Applied first: the read-back records every item of the profile, so a kind switched on does not
    // send this device's older value over the profile's
    await this.apply();
    await attached.watcher.publish();
  }

  /** `GET /me/profile`: the items with the devices they came from, the switches, and what was not applied here */
  async view(): Promise<MeshProfileView> {
    const { mesh, deviceId } = this.need();
    const [profile, devices] = await Promise.all([mesh.profile(), mesh.devices().catch(() => null)]);
    const names = new Map((devices?.devices ?? []).map((d) => [d.device, d.name]));
    const version = (v: MeshProfileVersion): MeshProfileVersionView => ({ op: v.op, device: v.device, deviceName: names.get(v.device) ?? null, atMs: v.atMs, origin: v.origin, removed: v.removed });
    const switches = profile.switches;
    const items = profile.items.map((item): MeshProfileItemView => {
      const op = effectiveOp(item, deviceId);
      const guard = isGuard(item.item);
      const last = this.last?.results.get(item.item);
      return {
        item: item.item,
        kind: item.kind,
        on: item.on,
        source: item.source,
        from: fromOf(item, op, version),
        overrides: item.overrides.map(version),
        conflict: item.conflict ? version(item.conflict) : null,
        guard,
        confirmed: guard && op !== null && switches.confirmed[item.item] === op,
        result: last ? resultOf(last) : null,
      };
    });
    const canary = this.opts.wiring.canary();
    const blocked: MeshProfileBlocked[] = [];
    for (const kind of PROFILE_KINDS) {
      const gate = canaryGate(kind, canary);
      if (gate) blocked.push({ kind, ...gate });
    }
    return {
      items,
      switches: { ...switches, secrets: { ...switches.secrets }, confirmed: { ...switches.confirmed } },
      secrets: this.secretItems(),
      blocked,
      lastApply: this.last ? { at: this.last.at, notApplied: [...this.last.results.values()].filter((r) => !SETTLED.has(r.outcome)).map(resultOf) } : null,
    };
  }

  /** The sign-ins and vault secrets this device holds that could travel: item keys only */
  private secretItems(): string[] {
    try {
      const { values } = collectProfile(this.opts.wiring);
      return [...values.keys()].filter((item) => {
        const kind = parseItem(item)?.kind;
        return kind === 'signin' || kind === 'secret';
      }).sort();
    } catch (error) {
      this.sayOnce(`secrets:${errorMessage(error)}`, `profile: could not list the secrets here: ${errorMessage(error)}`);
      return [];
    }
  }

  private published(report: PublishReport, deviceId: string): void {
    const items = report.result?.written.map((w) => w.item) ?? [];
    if (!items.length) return;
    this.opts.emit({ type: 'mesh.profile', title: 'Your profile changed on this device', change: 'changed', items, from: deviceId, notApplied: 0 });
  }

  private need(): { mesh: ProfileHostMesh; deviceId: string; watcher: ProfileWatcher } {
    if (!this.attached) throw new MeshError('not-enrolled', 'the profile does not run on this device');
    return this.attached;
  }

  private sayOnce(key: string, line: string): void {
    if (this.said.has(key)) return;
    this.said.add(key);
    this.opts.log?.(line);
  }
}

/** The version whose value applies here: this device's override, else the shared winner */
function fromOf(item: MeshProfileItem, op: string | null, version: (v: MeshProfileVersion) => MeshProfileVersionView): MeshProfileVersionView | null {
  if (item.source === 'override') {
    const own = item.overrides.find((o) => o.op === op);
    return own ? version(own) : null;
  }
  return item.shared ? version(item.shared) : null;
}
