import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord, type PlacementSettings } from '@claudio/shared';
import { writeAtomic } from '../config/files.ts';

/*
 * Whether this device places tasks on the person's other devices and takes theirs
 * (docs/mesh-placement.md). A settings document, so a JSON file in the data directory. Off by
 * default: with it off, a graph runs exactly as it did before placement existed.
 */

export const PLACEMENT_SETTINGS_FILE = 'placement.json';

export const DEFAULT_PLACEMENT_SETTINGS: PlacementSettings = { enabled: false };

/** Why a placement request is refused: the API answers with its status and code */
export class PlacementError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class PlacementSettingsStore {
  private current: PlacementSettings;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private readonly dataDir: string) {
    this.current = this.read();
  }

  get(): PlacementSettings {
    return { ...this.current };
  }

  get enabled(): boolean {
    return this.current.enabled;
  }

  /** Changes what is sent and writes the file; an unknown key or a value of the wrong type is refused whole */
  async update(raw: unknown): Promise<PlacementSettings> {
    if (!isRecord(raw)) throw new PlacementError(400, 'placement.bad-request', 'the body must be a JSON object');
    const next = { ...this.current };
    for (const [key, value] of Object.entries(raw)) {
      if (key !== 'enabled') throw new PlacementError(400, 'placement.bad-request', `unknown setting '${key}'`);
      if (typeof value !== 'boolean') throw new PlacementError(400, 'placement.bad-request', 'enabled must be true or false');
      next.enabled = value;
    }
    const run = this.writing.then(async () => {
      await writeAtomic(join(this.dataDir, PLACEMENT_SETTINGS_FILE), `${JSON.stringify(next, null, 2)}\n`);
      this.current = next;
      return this.get();
    });
    this.writing = run.catch(() => undefined);
    return run;
  }

  private read(): PlacementSettings {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(this.dataDir, PLACEMENT_SETTINGS_FILE), 'utf8'));
      return { enabled: isRecord(raw) && raw.enabled === true };
    } catch {
      return { ...DEFAULT_PLACEMENT_SETTINGS };
    }
  }
}
