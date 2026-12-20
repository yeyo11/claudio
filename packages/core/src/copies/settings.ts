import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord, type DeviceCopiesSettings, type MeshDeviceKind } from '@claudio/shared';
import { writeAtomic } from '../config/files.ts';

/*
 * Whether this device keeps copies of my other devices' chats (docs/plans/chats-across-devices.md,
 * D3). A settings document, so a JSON file in the data directory. With no file, a desktop or a laptop
 * keeps them and a server does not (the owner's answer 1); the person changes it on the Tú page. Off,
 * the lists still work and nothing can be read or continued.
 */

export const DEVICE_COPIES_SETTINGS_FILE = 'device-copies.json';

/** What `keep` is for a device of this kind when the person never said */
export const defaultKeep = (kind: MeshDeviceKind): boolean => kind !== 'server';

/** Why a request about copies is refused: the API answers with its status and code */
export class CopiesError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CopiesError';
  }
}

export class DeviceCopiesSettingsStore {
  /** What the file says; null while it says nothing and the default follows the device's kind */
  private stored: DeviceCopiesSettings | null;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly dataDir: string,
    private readonly kind: () => MeshDeviceKind,
  ) {
    this.stored = this.read();
  }

  get defaultKeep(): boolean {
    return defaultKeep(this.kind());
  }

  get(): DeviceCopiesSettings {
    return { keep: this.stored?.keep ?? this.defaultKeep };
  }

  get keep(): boolean {
    return this.get().keep;
  }

  /** Changes what is sent and writes the file; an unknown key or a value of the wrong type is refused whole */
  async update(raw: unknown): Promise<DeviceCopiesSettings> {
    if (!isRecord(raw)) throw new CopiesError(400, 'copies.bad-request', 'the body must be a JSON object');
    const next = this.get();
    for (const [key, value] of Object.entries(raw)) {
      if (key !== 'keep') throw new CopiesError(400, 'copies.bad-request', `unknown setting '${key}'`);
      if (typeof value !== 'boolean') throw new CopiesError(400, 'copies.bad-request', 'keep must be true or false');
      next.keep = value;
    }
    const run = this.writing.then(async () => {
      await writeAtomic(join(this.dataDir, DEVICE_COPIES_SETTINGS_FILE), `${JSON.stringify(next, null, 2)}\n`);
      this.stored = next;
      return this.get();
    });
    this.writing = run.catch(() => undefined);
    return run;
  }

  private read(): DeviceCopiesSettings | null {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(this.dataDir, DEVICE_COPIES_SETTINGS_FILE), 'utf8'));
      return isRecord(raw) && typeof raw.keep === 'boolean' ? { keep: raw.keep } : null;
    } catch {
      return null;
    }
  }
}
