import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { errorMessage, isRecord, type AuthMode, type DeviceAutoUpdateRun, type DeviceAutoUpdateSettings, type DeviceAutoUpdateView, type MyDevice, type MyDeviceUpdate } from '@claudio/shared';
import { writeAtomic } from '../config/files.ts';
import { updateDevices, type DeviceCaller } from './device-views.ts';
import { MeshError } from './protocol.ts';

/*
 * Keeping my devices up to date (docs/mesh-devices.md, "Automatic updates"): a person-only setting,
 * kept in a JSON file because it is a setting, and a scheduler that runs Update all my devices on
 * its own, each run recorded as a row because the runs accumulate.
 */

export const DEVICE_AUTO_UPDATE_FILE = 'device-auto-update.json';
export const DEFAULT_DEVICE_AUTO_UPDATE_SETTINGS: DeviceAutoUpdateSettings = { enabled: false };

/**
 * Hourly because a run that downloads a release (`started`) cannot apply it: the next run finds it
 * ready and applies it, once nothing runs there. A longer period would leave a device downloaded
 * but not updated for as long.
 */
export const AUTO_UPDATE_INTERVAL_MS = 60 * 60_000;
/** The first run after the start or the switch-on: time for the mesh to connect and for the person to turn it off again */
export const AUTO_UPDATE_FIRST_DELAY_MS = 10 * 60_000;
/** Runs kept in the database */
export const AUTO_UPDATE_KEEP_RUNS = 50;
/** Runs the view lists */
export const AUTO_UPDATE_VIEW_RUNS = 20;

export class DeviceAutoUpdateError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class DeviceAutoUpdateStore {
  private current: DeviceAutoUpdateSettings;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private readonly dataDir: string) {
    this.current = this.read();
  }

  get(): DeviceAutoUpdateSettings {
    return { ...this.current };
  }

  get enabled(): boolean {
    return this.current.enabled;
  }

  /** Changes what is sent and writes the file; an unknown key or a value of the wrong type is refused whole */
  async update(raw: unknown): Promise<DeviceAutoUpdateSettings> {
    if (!isRecord(raw)) throw new DeviceAutoUpdateError(400, 'device-auto-update.bad-request', 'the body must be a JSON object');
    const next = { ...this.current };
    for (const [key, value] of Object.entries(raw)) {
      if (key !== 'enabled') throw new DeviceAutoUpdateError(400, 'device-auto-update.bad-request', `unknown setting '${key}'`);
      if (typeof value !== 'boolean') throw new DeviceAutoUpdateError(400, 'device-auto-update.bad-request', 'enabled must be true or false');
      next.enabled = value;
    }
    const run = this.writing.then(async () => {
      await writeAtomic(join(this.dataDir, DEVICE_AUTO_UPDATE_FILE), `${JSON.stringify(next, null, 2)}\n`);
      this.current = next;
      return this.get();
    });
    this.writing = run.catch(() => undefined);
    return run;
  }

  private read(): DeviceAutoUpdateSettings {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(this.dataDir, DEVICE_AUTO_UPDATE_FILE), 'utf8'));
      return { enabled: isRecord(raw) && raw.enabled === true };
    } catch {
      return { ...DEFAULT_DEVICE_AUTO_UPDATE_SETTINGS };
    }
  }
}

interface RunRow {
  id: number;
  at_ms: number;
  version: string;
  skipped: string | null;
  devices: string;
}

/** The recorded runs: the newest `AUTO_UPDATE_KEEP_RUNS` rows of `device_auto_update_runs` */
export class DeviceAutoUpdateRuns {
  constructor(private readonly db: DatabaseSync) {}

  add(run: Omit<DeviceAutoUpdateRun, 'id'>): DeviceAutoUpdateRun {
    const inserted = this.db.prepare('INSERT INTO device_auto_update_runs (at_ms, version, skipped, devices) VALUES (?, ?, ?, ?)').run(run.atMs, run.version, run.skipped, JSON.stringify(run.devices));
    this.db.prepare('DELETE FROM device_auto_update_runs WHERE id NOT IN (SELECT id FROM device_auto_update_runs ORDER BY id DESC LIMIT ?)').run(AUTO_UPDATE_KEEP_RUNS);
    return { id: Number(inserted.lastInsertRowid), ...run };
  }

  /** Newest first */
  list(limit = AUTO_UPDATE_VIEW_RUNS): DeviceAutoUpdateRun[] {
    const rows = this.db.prepare('SELECT id, at_ms, version, skipped, devices FROM device_auto_update_runs ORDER BY id DESC LIMIT ?').all(limit) as unknown as RunRow[];
    return rows.map((row) => ({ id: row.id, atMs: row.at_ms, version: row.version, skipped: row.skipped, devices: JSON.parse(row.devices) as MyDeviceUpdate[] }));
  }
}

export interface DeviceAutoUpdaterOptions {
  settings: DeviceAutoUpdateStore;
  runs: DeviceAutoUpdateRuns;
  /** The person's devices; rejects with a `MeshError` while the mesh is not running or this device is not enrolled */
  devices: () => Promise<MyDevice[]>;
  /** Built per run: who it asks as depends on this device's identity at that moment */
  caller: () => DeviceCaller;
  authMode: () => AuthMode;
  /** The version this device runs */
  version: string;
  log?: (message: string) => void;
  now?: () => number;
  /** Injected so a test needs no real timers */
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Per-device deadline of a run, passed to `updateDevices` */
  timeoutMs?: number;
}

/** The code a refused mesh call is recorded under: the same as the routes answer */
function skipCode(error: unknown): string {
  if (error instanceof MeshError) {
    if (error.reason === 'unavailable' || error.reason === 'disconnected') return 'mesh-unavailable';
    return `mesh-${error.reason}`;
  }
  return 'error';
}

/** Update all my devices on a schedule, while the setting is on */
export class DeviceAutoUpdater {
  private timer: unknown = null;
  private nextAt: number | null = null;
  private stopped = false;
  private running: Promise<DeviceAutoUpdateRun> | null = null;
  private readonly now: () => number;
  private readonly setTimer: (run: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(private readonly opts: DeviceAutoUpdaterOptions) {
    this.now = opts.now ?? Date.now;
    this.setTimer =
      opts.setTimer ??
      ((run, ms) => {
        const handle = setTimeout(run, ms);
        // A timer never keeps the process alive
        handle.unref();
        return handle;
      });
    this.clearTimer = opts.clearTimer ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));
  }

  /** Arms the first run when the setting is on; call once the core is up */
  start(): void {
    this.stopped = false;
    this.refresh();
  }

  /** Follows the setting: on arms the first run (unless one is armed), off cancels the timer */
  refresh(): void {
    if (this.stopped) return;
    if (!this.opts.settings.enabled) return this.cancel();
    if (this.timer === null) this.arm(AUTO_UPDATE_FIRST_DELAY_MS);
  }

  /** No timer is left; a run in flight finishes but arms nothing */
  stop(): void {
    this.stopped = true;
    this.cancel();
  }

  get nextRunMs(): number | null {
    return this.nextAt;
  }

  view(): DeviceAutoUpdateView {
    return { settings: this.opts.settings.get(), nextRunMs: this.nextAt, runs: this.opts.runs.list(AUTO_UPDATE_VIEW_RUNS) };
  }

  /** One run now, recorded; two at once share the one in flight */
  runNow(): Promise<DeviceAutoUpdateRun> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private arm(ms: number): void {
    this.cancel();
    this.nextAt = this.now() + ms;
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.nextAt = null;
      void this.tick();
    }, ms);
  }

  private cancel(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.nextAt = null;
  }

  private async tick(): Promise<void> {
    if (this.stopped || !this.opts.settings.enabled) return;
    try {
      await this.runNow();
    } catch (error) {
      this.opts.log?.(`device auto-update: the run failed: ${errorMessage(error)}`);
    }
    // Switched off or stopped while it ran: nothing is armed
    if (!this.stopped && this.opts.settings.enabled && this.timer === null) this.arm(AUTO_UPDATE_INTERVAL_MS);
  }

  private async run(): Promise<DeviceAutoUpdateRun> {
    const { version } = this.opts;
    const record = (skipped: string | null, devices: MyDeviceUpdate[]): DeviceAutoUpdateRun => this.opts.runs.add({ atMs: this.now(), version, skipped, devices });
    // The gateway's rule: under `none` every process of this machine is the owner of every device
    if (this.opts.authMode() === 'none') return this.skipped(record('forward.needs-auth', []));
    let devices: MyDevice[];
    try {
      devices = await this.opts.devices();
    } catch (error) {
      return this.skipped(record(skipCode(error), []));
    }
    const result = await updateDevices(devices, this.opts.caller(), { version, noDowngrade: true, ...(this.opts.timeoutMs === undefined ? {} : { timeoutMs: this.opts.timeoutMs }) });
    const saved = record(null, result);
    const counts = new Map<string, number>();
    for (const device of result) counts.set(device.outcome, (counts.get(device.outcome) ?? 0) + 1);
    this.opts.log?.(`device auto-update: ${String(result.length)} devices (${[...counts].map(([outcome, n]) => `${outcome} ${String(n)}`).join(', ')})`);
    return saved;
  }

  private skipped(run: DeviceAutoUpdateRun): DeviceAutoUpdateRun {
    this.opts.log?.(`device auto-update: skipped (${run.skipped ?? ''})`);
    return run;
  }
}
