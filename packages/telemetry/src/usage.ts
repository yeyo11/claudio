import { USAGE_COUNTERS } from '@claudio/shared';
import type { TelemetryIdentity } from './event.ts';

/** One day's count of one screen or feature */
export interface UsageRow {
  day: string;
  name: string;
  count: number;
}

interface Attribute {
  value: string;
  type: 'string';
}

export interface UsageMetric {
  timestamp: number;
  trace_id: string;
  name: string;
  type: 'counter';
  value: number;
  attributes: Record<string, Attribute>;
}

/** The payload of a `trace_metric` item, Sentry's Application Metrics */
export interface UsageReport {
  version: 2;
  ingest_settings: { infer_ip: 'never'; infer_user_agent: 'never' };
  items: UsageMetric[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The protocol asks every metric for a trace: a new random one each, so none links two of them */
const traceId = (): string => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * The usage counts as they leave: how often each screen or feature was used on a day, for which
 * release and distribution. No installation id, and the only time in it is the day. A row that is not
 * one of Claudio's counters is left out; null when none is left.
 */
export function usageReport(rows: readonly UsageRow[], { release, distribution }: TelemetryIdentity): UsageReport | null {
  const text = (value: string): Attribute => ({ value, type: 'string' });
  const items = rows
    .filter(({ day, name, count }) => DAY.test(day) && !Number.isNaN(Date.parse(day)) && (USAGE_COUNTERS as readonly string[]).includes(name) && Number.isInteger(count) && count > 0)
    .map(({ day, name, count }): UsageMetric => ({
      timestamp: Date.parse(`${day}T00:00:00Z`) / 1000,
      trace_id: traceId(),
      name,
      type: 'counter',
      value: count,
      attributes: { day: text(day), ...(release ? { 'sentry.release': text(release) } : {}), ...(distribution ? { distribution: text(distribution) } : {}) },
    }));
  return items.length > 0 ? { version: 2, ingest_settings: { infer_ip: 'never', infer_user_agent: 'never' }, items } : null;
}
