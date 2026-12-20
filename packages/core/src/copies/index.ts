import { statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { AuthMode, DeviceCopiesView, DeviceCopyModelTotals, DeviceCopyTotals, MeshDeviceKind, OrchestrationSummary } from '@claudio/shared';
import { isRecord } from '@claudio/shared';
import type { ChatService } from '../chat-service.ts';
import { DEFAULT_ORIGINS } from '../chat-service.ts';
import type { ChatUploads } from '../chat-uploads.ts';
import type { ChatManager } from '../chats.ts';
import type { Db } from '../db.ts';
import type { MeshHost } from '../mesh-host.ts';
import type { CoreConfig } from '../paths.ts';
import type { ProjectStore } from '../projects.ts';
import type { SessionStore } from '../sessions.ts';
import type { UploadStore } from '../uploads.ts';
import { Continuations } from './continuations.ts';
import { CopyContinuer } from './continue.ts';
import { GitFacts } from './git-facts.ts';
import { CopyPuller } from './puller.ts';
import { CopyReader } from './reader.ts';
import { CopiesError, DeviceCopiesSettingsStore } from './settings.ts';
import { CopySource, MANIFEST_CHATS } from './source.ts';
import { DeviceCopyStore } from './store.ts';

/*
 * The chats of my devices that are off (docs/plans/chats-across-devices.md): what this device serves
 * of its own chats to my others (`source`), and what it keeps of theirs (`store`, the files under
 * `<data>/device-copies/<device>/`), pulled by the `puller`, read by the `reader` and continued here by
 * the `continuer`. Everything is a pull, by each device from each other one, over the gateway.
 */

export * from './continuations.ts';
export * from './continue.ts';
export * from './git-facts.ts';
export * from './puller.ts';
export * from './reader.ts';
export * from './settings.ts';
export * from './source.ts';
export * from './store.ts';

/** All copies together: past it, the files of the least recently active chats go and their rows stay `evicted` */
export const COPIES_CAP_BYTES = 1024 * 1024 * 1024;
/** Under this much free disk nothing more is copied; the lists go on */
export const COPIES_FREE_FLOOR_BYTES = 5 * 1024 * 1024 * 1024;
/** A chat whose last activity is older goes, files and row */
export const COPIES_MAX_AGE_DAYS = 30;
/** A row the origin's manifest no longer holds is hidden at once and deleted this long after */
export const COPIES_MISSING_GRACE_MS = 24 * 60 * 60 * 1000;

/** The folder of every copy, under the data directory */
export const DEVICE_COPIES_DIR = 'device-copies';

/** A mesh device id: 64 hexadecimal characters. Anything else never names a folder */
const DEVICE_ID = /^[0-9a-f]{64}$/;

export const isCopyDevice = (value: string): boolean => DEVICE_ID.test(value);

/** What the core hands the copies: its own services, which each part uses as it needs */
export interface DeviceCopiesDeps {
  config: CoreConfig;
  db: Db;
  kind: () => MeshDeviceKind;
  mesh: MeshHost;
  authMode: () => AuthMode;
  chats: ChatService;
  runtime: ChatManager;
  sessions: SessionStore;
  projects: ProjectStore;
  uploads: UploadStore;
  chatUploads: ChatUploads;
  orchestrations: () => OrchestrationSummary[];
  /** The main transcript of one of this device's chats; null when it has none */
  transcriptFile: (chatId: string) => Promise<string | null>;
  audit: (row: { actor: string; method: string; path: string; status: number; summary: string }) => void;
  log: (message: string) => void;
  now?: () => number;
}

/** What every part of the copies is built with */
export interface CopiesContext extends DeviceCopiesDeps {
  settings: DeviceCopiesSettingsStore;
  store: DeviceCopyStore;
  /** `<data>/device-copies`, 0700 */
  dir: string;
  /** This device's id in the mesh; null before it is enrolled */
  self(): string | null;
  /** `<dir>/<device>`: refuses anything but a device id */
  deviceDir(device: string): string;
  /** `<dir>/<device>/projects`: the root a `SessionStore` over that device's copies reads */
  projectsDirOf(device: string): string;
  /**
   * Where a manifest's file name lands here: a chat's files under `projects/copy/` (one project folder,
   * so the store lists them as one), uploads under `uploads/`. The name is held to the manifest's pattern.
   */
  copyPath(device: string, path: string): string;
}

/** The folder name under `projects/` that holds a device's copied transcripts */
export const COPY_PROJECT = 'copy';

/** The totals on a chat's record, read from its row without its executions */
function reportedOf(db: Db, chatId: string): DeviceCopyTotals | null {
  const row = db.connection.prepare('SELECT json FROM chats WHERE id = ?').get(chatId) as { json: string } | undefined;
  if (!row) return null;
  try {
    const record: unknown = JSON.parse(row.json);
    const reported = isRecord(record) ? record.reported : undefined;
    if (!isRecord(reported) || typeof reported.costUsd !== 'number' || !Array.isArray(reported.models)) return null;
    const models = reported.models.filter((m): m is DeviceCopyModelTotals => isRecord(m) && typeof m.model === 'string');
    return { costUsd: reported.costUsd, models };
  } catch {
    return null;
  }
}

export class DeviceCopies {
  readonly settings: DeviceCopiesSettingsStore;
  readonly store: DeviceCopyStore;
  readonly git: GitFacts;
  readonly source: CopySource;
  readonly puller: CopyPuller;
  readonly reader: CopyReader;
  readonly continuer: CopyContinuer;
  readonly continuations: Continuations;
  readonly context: CopiesContext;

  constructor(deps: DeviceCopiesDeps) {
    const dir = join(deps.config.dataDir, DEVICE_COPIES_DIR);
    this.settings = new DeviceCopiesSettingsStore(deps.config.dataDir, deps.kind);
    this.store = new DeviceCopyStore(deps.db.connection);
    this.git = new GitFacts(undefined, deps.now);
    const deviceDir = (device: string): string => {
      if (!isCopyDevice(device)) throw new CopiesError(404, 'copies.no-device', 'no copies are kept of that device');
      return join(dir, device);
    };
    const self = (): string | null => deps.mesh.status.identity?.deviceId ?? null;
    this.context = {
      ...deps,
      settings: this.settings,
      store: this.store,
      dir,
      self,
      deviceDir,
      projectsDirOf: (device) => join(deviceDir(device), 'projects'),
      copyPath: (device, path) => {
        const at = path.startsWith('uploads/') ? join(deviceDir(device), path) : join(deviceDir(device), 'projects', COPY_PROJECT, path);
        // The pattern has no dot segment, so a joined name never leaves the device's folder; checked anyway
        if (!at.startsWith(`${deviceDir(device)}/`)) throw new CopiesError(400, 'copies.bad-path', 'not a name of the manifest');
        return at;
      },
    };
    this.source = new CopySource({
      store: this.store,
      git: this.git,
      self,
      chats: async () => (await deps.chats.page({ origins: DEFAULT_ORIGINS, limit: MANIFEST_CHATS })).chats,
      orchestrations: deps.orchestrations,
      projectsDir: deps.config.projectsDir,
      transcriptFile: deps.transcriptFile,
      knownUploads: (chatId) => (deps.db.chatUploadsScanned(chatId) ? deps.db.chatUploads(chatId).map((u) => u.uploadId) : null),
      scanUploads: (chatId) => void deps.chatUploads.of(chatId).catch(() => undefined),
      uploadsDir: deps.uploads.dir,
      reported: (chatId) => reportedOf(deps.db, chatId),
      audit: deps.audit,
      ...(deps.now ? { now: deps.now } : {}),
    });
    this.puller = new CopyPuller(this.context);
    this.reader = new CopyReader(this.context);
    this.continuer = new CopyContinuer(this.context);
    this.continuations = new Continuations(this.context);
  }

  /** Arms the pulls; the API calls it once it is up */
  start(): void {
    this.puller.start();
    this.continuations.start();
  }

  stop(): void {
    this.puller.stop();
    this.continuations.stop();
  }

  /** At boot, before anything starts: what a crash left half done is cleared */
  recover(): void {
    try {
      this.continuer.recover();
    } catch (error) {
      this.context.log(`copies: clearing what a crash left staged failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** `GET /me/device-copies`: the setting, what each device's copies take here, its last round and the disk */
  async view(): Promise<DeviceCopiesView> {
    const pulls = new Map(this.store.pulls().map((p) => [p.device, p]));
    const devices = this.store.devices().map((device) => {
      const chats = this.store.chats({ device });
      const pull = pulls.get(device);
      return {
        device,
        name: pull?.name ?? device.slice(0, 12),
        chats: chats.length,
        copied: chats.filter((c) => c.bytes > 0).length,
        orchestrations: this.store.orchestrations({ device }).length,
        bytes: chats.reduce((sum, c) => sum + c.bytes, 0),
        pulledAt: pull?.pulledAt ?? null,
        error: pull?.error ?? null,
      };
    });
    const freeBytes = await this.freeBytes();
    return {
      settings: this.settings.get(),
      defaultKeep: this.settings.defaultKeep,
      devices,
      totalBytes: devices.reduce((sum, d) => sum + d.bytes, 0),
      limitBytes: COPIES_CAP_BYTES,
      freeBytes,
      lowDisk: freeBytes !== null && freeBytes < COPIES_FREE_FLOOR_BYTES,
    };
  }

  /** Free bytes on the disk the copies live on (the data directory's, before the first copy); null when it cannot be read */
  async freeBytes(): Promise<number | null> {
    try {
      const fs = await statfs(this.context.config.dataDir);
      return fs.bavail * fs.bsize;
    } catch {
      return null;
    }
  }

  /**
   * `DELETE /me/device-copies/:device`: every file and row this device keeps of that one, its
   * continuations aside. Through the puller, which first stops that device's turn and waits for it:
   * a pull that went on would write files after the folder went, and nothing would remove them.
   */
  async forget(device: string): Promise<void> {
    // Refuses anything but a device id
    this.context.deviceDir(device);
    await this.puller.forget(device);
    this.reader.forget(device);
  }
}
