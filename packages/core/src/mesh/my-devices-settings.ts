import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord, type MyDevicesLimits, type MyDevicesRetention, type MyDevicesSettings } from '@claudio/shared';
import { writeAtomic } from '../config/files.ts';
import { SharedProjectError } from '../shared-projects.ts';

/*
 * The settings of the private space between the person's own devices (docs/my-devices-channel.md):
 * retention and the optional caps on what a chat writes. Per device, in `my-devices.json`, because it is a
 * settings-shaped document. The owner's rule: no usage limit is on by default, so every value starts null
 * and exists only as a switch the person turns on, with the plan's value as the suggestion.
 */

export const MY_DEVICES_FILE = 'my-devices.json';

export const DEFAULT_MY_DEVICES_SETTINGS: MyDevicesSettings = {
  retention: { maxAgeDays: null, maxOpsPerScope: null, maxScopes: null },
  limits: { postsPerHour: null, messagesPerHour: null, topicClaims: null },
};

/** What the screen fills in when the person switches a limit on: the values the plan first proposed */
export const MY_DEVICES_SUGGESTED = {
  retention: { maxAgeDays: 30, maxOpsPerScope: 20_000, maxScopes: 256 },
  limits: { postsPerHour: 120, messagesPerHour: 60, topicClaims: 256 },
} as const;

/** The highest value of each setting: a shape check on a number, never a limit of its own */
const MAX: { retention: Record<keyof MyDevicesRetention, number>; limits: Record<keyof MyDevicesLimits, number> } = {
  retention: { maxAgeDays: 36_500, maxOpsPerScope: 100_000_000, maxScopes: 1_000_000 },
  limits: { postsPerHour: 100_000, messagesPerHour: 100_000, topicClaims: 1_000_000 },
};

function bad(message: string): never {
  throw new SharedProjectError(message, 400, 'bad-request');
}

/** A positive whole number up to `max`, or null for off */
function setting(value: unknown, field: string, max: number): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) bad(`${field} must be a whole number from 1 to ${String(max)}, or null for off`);
  return value;
}

function group<K extends string>(raw: unknown, name: string, current: Record<K, number | null>, max: Record<K, number>): Record<K, number | null> {
  if (!isRecord(raw)) bad(`${name} must be an object`);
  const next = { ...current };
  for (const [key, value] of Object.entries(raw)) {
    if (!(key in max)) bad(`unknown field '${name}.${key}'`);
    next[key as K] = setting(value, `${name}.${key}`, max[key as K]);
  }
  return next;
}

/** The settings a request makes of `current`: only the fields given change */
export function parseMyDevicesSettings(raw: unknown, current: MyDevicesSettings): MyDevicesSettings {
  if (!isRecord(raw)) bad('the body must be a JSON object');
  const next: MyDevicesSettings = { retention: { ...current.retention }, limits: { ...current.limits } };
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'retention') next.retention = group(value, 'retention', next.retention, MAX.retention);
    else if (key === 'limits') next.limits = group(value, 'limits', next.limits, MAX.limits);
    else bad(`unknown field '${key}'`);
  }
  return next;
}

export class MyDevicesSettingsStore {
  private current: MyDevicesSettings;

  constructor(private readonly dataDir: string) {
    this.current = this.read();
  }

  get(): MyDevicesSettings {
    return { retention: { ...this.current.retention }, limits: { ...this.current.limits } };
  }

  async set(raw: unknown): Promise<MyDevicesSettings> {
    const next = parseMyDevicesSettings(raw, this.current);
    await writeAtomic(join(this.dataDir, MY_DEVICES_FILE), `${JSON.stringify({ v: 1, ...next }, null, 2)}\n`);
    this.current = next;
    return this.get();
  }

  private read(): MyDevicesSettings {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(this.dataDir, MY_DEVICES_FILE), 'utf8'));
      if (!isRecord(raw)) return DEFAULT_MY_DEVICES_SETTINGS;
      const { v: _v, ...rest } = raw;
      return parseMyDevicesSettings(rest, DEFAULT_MY_DEVICES_SETTINGS);
    } catch {
      // A missing file or one a `PUT` would refuse: nothing is limited, which is the default
      return DEFAULT_MY_DEVICES_SETTINGS;
    }
  }
}
