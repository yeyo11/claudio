import type { Rebuild, TelemetryEvent } from './event.ts';

/**
 * Sentry's envelope, as its SDKs hand it to a transport: a header, then items that each have a header
 * and a payload. Typed as unknown because that is what it is: an old page's bundle wrote it, or an SDK
 * whose next version adds a kind of item.
 */
export type RawEnvelope = readonly [header: unknown, items: unknown];

export type TelemetryItem = [header: { type: 'event' | 'transaction' }, payload: TelemetryEvent];
export type TelemetryEnvelope = [header: { event_id: string; sent_at: string }, items: [TelemetryItem]];

/**
 * An envelope rebuilt from its one event, or null when nothing in it may be sent. This is the guard
 * that counts, and it runs in the transport, after every SDK hook: an attachment put on a scope
 * reaches the transport although `beforeSend` had rebuilt the event beside it
 * (docs/plans/telemetry.md, C2). Attachments, sessions, logs, client reports, spans sent on their
 * own and the header's trace context are absent because nothing here copies them.
 */
export function rebuildEnvelope(raw: RawEnvelope, rebuild: Rebuild, now: () => Date = () => new Date()): TelemetryEnvelope | null {
  const items: readonly unknown[] = Array.isArray(raw[1]) ? raw[1] : [];
  for (const item of items) {
    if (!Array.isArray(item)) continue;
    const [header, payload] = item as readonly unknown[];
    const type = (header as { type?: unknown } | null | undefined)?.type;
    if (type !== 'event' && type !== 'transaction') continue;
    const event = rebuild(payload);
    // The header names the kind Sentry reads, the payload the one that was checked: they must agree
    if (event === null || (event.type === 'transaction') !== (type === 'transaction')) continue;
    return [{ event_id: event.event_id, sent_at: now().toISOString() }, [[{ type }, event]]];
  }
  return null;
}
