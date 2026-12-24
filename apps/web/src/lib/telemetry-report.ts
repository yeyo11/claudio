/*
 * The two things What we send does with a report: make a test one, and name one in its row.
 */
import { telemetry } from './telemetry';

/**
 * A report with nothing in it but that it was asked for. It goes the way every error goes, so what
 * the ledger shows afterwards is what a real one would look like. The class is named by hand: a
 * minified build renames it, and the server keeps only the classes it finds in the source.
 */
class TelemetryTestError extends Error {
  constructor() {
    super('Test report asked for from Settings');
    this.name = 'TelemetryTestError';
  }
}

export function sendTestReport(): void {
  telemetry.report(new TelemetryTestError());
}

const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined);

/** What a stored report is about: an error's class, or the route a timing measured. Both are literals of the source */
export function reportSubject(event: Record<string, unknown> | null): string {
  const transaction = field(event, 'transaction');
  if (typeof transaction === 'string') return transaction;
  const values = field(field(event, 'exception'), 'values');
  const type = Array.isArray(values) ? field(values.at(-1), 'type') : undefined;
  return typeof type === 'string' ? type : '';
}
