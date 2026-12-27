import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { TrackerId, TrackersSettings } from '@claudio/shared';
import { writeAtomic } from '../config/files.ts';
import type { CoreConfig } from '../paths.ts';
import { TRACKER_IDS } from './ids.ts';
import { isRecord } from '@claudio/shared';


/**
 * What other members of a shared project may make this device spend of its tracker accounts in an hour,
 * per member and per item, unless the person changes it: the owner's ruling 1 keeps the limits on what
 * other people can cause on by default, with the values they always had (`SUGGESTED_*_CALLS_PER_HOUR`)
 */
export const DEFAULT_MESH_CALLS = { memberPerHour: 60, itemPerHour: 6 } as const;

/** Every tracker on, searching for its binary, and the default limits on what other members spend: what an absent file reads as. */
export function defaultTrackersSettings(ids: readonly TrackerId[] = TRACKER_IDS): TrackersSettings {
  return { trackers: Object.fromEntries(ids.map((id) => [id, { enabled: true, binaryPath: null }])) as TrackersSettings['trackers'], meshCalls: { ...DEFAULT_MESH_CALLS } };
}

/** The most a call limit may be set to: far past any tracker's own hourly allowance */
const MAX_CALLS_PER_HOUR = 100_000;

/** A call limit as sent: absent keeps the default, null is the person's no limit */
function callLimit(value: unknown, field: keyof typeof DEFAULT_MESH_CALLS): number | null {
  if (value === undefined) return DEFAULT_MESH_CALLS[field];
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_CALLS_PER_HOUR) throw new Error(`meshCalls.${field} must be a whole number from 1 to ${String(MAX_CALLS_PER_HOUR)}, or null for no limit`);
  return value;
}

/**
 * `trackers.json` in the data directory: which trackers are on and a binary of the person's own.
 * Absent until the first save. Detection reads it on every pass, so the parsed document is kept in
 * memory and replaced by `set`.
 */
export class TrackersSettingsStore {
  private readonly file: string;
  private readonly ids: readonly TrackerId[];
  private cached: TrackersSettings | null = null;

  constructor(config: Pick<CoreConfig, 'dataDir'>, ids: readonly TrackerId[] = TRACKER_IDS) {
    this.file = join(config.dataDir, 'trackers.json');
    this.ids = ids;
    mkdirSync(config.dataDir, { recursive: true });
  }

  get(): TrackersSettings {
    this.cached ??= this.read();
    return structuredClone(this.cached);
  }

  /** Replaces the document whole, validated; a tracker missing from it keeps the defaults */
  async set(input: unknown): Promise<TrackersSettings> {
    const parsed = this.parse(input);
    await writeAtomic(this.file, `${JSON.stringify(parsed, null, 2)}\n`);
    this.cached = parsed;
    return this.get();
  }

  private read(): TrackersSettings {
    if (!existsSync(this.file)) return defaultTrackersSettings(this.ids);
    try {
      return this.parse(this.known(JSON.parse(readFileSync(this.file, 'utf8'))));
    } catch {
      // A hand edit that went bad reads as the defaults rather than keeping every tracker off
      return defaultTrackersSettings(this.ids);
    }
  }

  /** A file written by a build that knew a tracker this one does not (Jira, dropped) keeps the rest */
  private known(input: unknown): unknown {
    if (!isRecord(input) || !isRecord(input.trackers)) return input;
    const ids = this.ids as readonly string[];
    return { ...input, trackers: Object.fromEntries(Object.entries(input.trackers).filter(([id]) => ids.includes(id))) };
  }

  private parse(input: unknown): TrackersSettings {
    if (!isRecord(input)) throw new Error('settings must be an object');
    const result = defaultTrackersSettings(this.ids);
    if (input.meshCalls !== undefined && input.meshCalls !== null) {
      if (!isRecord(input.meshCalls)) throw new Error('meshCalls must be an object');
      result.meshCalls = { memberPerHour: callLimit(input.meshCalls.memberPerHour, 'memberPerHour'), itemPerHour: callLimit(input.meshCalls.itemPerHour, 'itemPerHour') };
    }
    if (input.trackers === undefined) return result;
    if (!isRecord(input.trackers)) throw new Error('trackers must be an object');
    for (const [id, entry] of Object.entries(input.trackers)) {
      if (!(this.ids as readonly string[]).includes(id)) throw new Error(`trackers key must be one of ${this.ids.join(', ')}`);
      if (!isRecord(entry)) throw new Error(`trackers.${id} must be an object`);
      if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') throw new Error(`trackers.${id}.enabled must be a boolean`);
      const path = entry.binaryPath ?? null;
      if (path !== null && (typeof path !== 'string' || path.length > 4096 || !isAbsolute(path))) {
        throw new Error(`trackers.${id}.binaryPath must be an absolute path or null`);
      }
      result.trackers[id as TrackerId] = { enabled: entry.enabled ?? true, binaryPath: path };
    }
    return result;
  }
}
